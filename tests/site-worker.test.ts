/**
 * The hosted viewer's Worker (`site/src/worker.ts`): what it refuses, how it passes git through, and what its API
 * sends. `fetch` and the Cache API are stubbed: gist.github.com answers owners from `gists` (each gist id → its owner)
 * and git from `upstream`, and records what was asked.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blobText } from "../site/src/git.js";
import worker, { type Env } from "../site/src/worker.js";

const ID = "267b12b99b123da9e113735ce5996e76";
const OTHER = "0123456789abcdef0123";

let asked: { method: string; url: string; headers: Record<string, string> }[];
let gists: Record<string, string>;
const cache = new Map<string, Response>();
type Upstream = (path: string, init: RequestInit) => Response;
const stub: Upstream = () =>
  new Response("0000", { headers: { "Content-Type": "application/x-git-upload-pack-advertisement", "Set-Cookie": "x=1" } });
let upstream: Upstream;

beforeEach(() => {
  asked = [];
  gists = { [ID]: "alice", [OTHER]: "mallory" };
  cache.clear();
  upstream = stub;
  vi.stubGlobal("caches", {
    default: {
      match: async (req: Request) => cache.get(req.url)?.clone(),
      put: async (req: Request, res: Response) => void cache.set(req.url, res),
    },
  });
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    asked.push({ method: init.method ?? "GET", url: input, headers: Object.fromEntries(new Headers(init.headers)) });
    const id = url.pathname.split("/")[1]!.replace(/\.git$/, "");
    if (url.pathname === `/${id}` && init.method === "HEAD") {
      return gists[id]
        ? new Response(null, { status: 302, headers: { Location: `https://gist.github.com/${gists[id]}/${id}` } })
        : new Response(null, { status: 404 });
    }
    return upstream(url.pathname + url.search, init);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const assets: string[] = [];
const env = (owners: string, limited = false): Env => ({
  OWNERS: owners,
  ASSETS: { fetch: async (req: Request) => (assets.push(new URL(req.url).pathname), new Response("page")) } as unknown as Fetcher,
  LIMIT: { limit: async () => ({ success: !limited }) } as RateLimit,
});

async function get(path: string, e: Env, init?: RequestInit): Promise<[number, unknown]> {
  const r = await worker.fetch!(new Request(`https://thrds.example${path}`, init) as never, e);
  const type = r.headers.get("Content-Type") ?? "";
  return [r.status, type.startsWith("application/json") ? await r.json() : await r.text()];
}

const refs = (id: string) => `/git/${id}.git/info/refs?service=git-upload-pack`;

describe("the gate", () => {
  it("serves the page for anything but the API and git", async () => {
    assets.length = 0;
    expect(await get("/", env("alice"))).toEqual([200, "page"]);
    expect(await get(`/g/${ID}`, env("alice"))).toEqual([200, "page"]);
    expect(assets).toEqual(["/", `/g/${ID}`]);
    expect(asked).toEqual([]);
  });

  it("refuses what isn't a gist id, without asking GitHub", async () => {
    expect(await get("/g/nope/api/raw", env("*"))).toEqual([404, { error: "not a gist id" }]);
    expect(await get(`/git/${ID.slice(1)}.git/info/refs?service=git-upload-pack`, env("*"))).toEqual([404, { error: "not a gist id" }]);
    expect(asked).toEqual([]);
  });

  it("refuses gists by anyone not in OWNERS, and remembers who owns what", async () => {
    expect(await get(refs(OTHER), env("alice, bob"))).toEqual([403, { error: "this viewer shows gists by alice, bob, not mallory" }]);
    expect(await get(refs(OTHER), env("alice, bob"))).toEqual([403, { error: "this viewer shows gists by alice, bob, not mallory" }]);
    gists = {};
    expect(await get(refs("ffffffffffffffffffff"), env("alice"))).toEqual([404, { error: "no gist ffffffffffffffffffff" }]);
    expect(asked.map((a) => `${a.method} ${a.url}`)).toEqual([
      `HEAD https://gist.github.com/${OTHER}`,
      "HEAD https://gist.github.com/ffffffffffffffffffff",
    ]);
  });

  it("remembers owners, but not a lookup that failed", async () => {
    let down = true;
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) =>
      down && init.method === "HEAD" ? (asked.push({ method: "HEAD", url: input, headers: {} }), new Response(null, { status: 503 })) : real(input, init),
    );
    expect(await get(refs(ID), env("alice"))).toEqual([502, { error: `couldn't look up gist ${ID}'s owner: GitHub said 503` }]);
    down = false;
    expect(await get(refs(ID), env("alice"))).toEqual([200, "0000"]);
    expect(await get(refs(ID), env("alice"))).toEqual([200, "0000"]);
    expect(asked.filter((a) => a.method === "HEAD").length).toBe(2);
  });

  it("lets OWNERS=* show any gist, without looking up owners", async () => {
    expect(await get(refs(OTHER), env("*"))).toEqual([200, "0000"]);
    expect(asked.map((a) => `${a.method} ${a.url}`)).toEqual([`GET https://gist.github.com/${OTHER}.git/info/refs?service=git-upload-pack`]);
  });

  it("limits each client's rate", async () => {
    expect(await get(refs(ID), env("alice", true))).toEqual([429, { error: "too many requests; try again in a minute" }]);
    expect(asked).toEqual([]);
  });
});

describe("git", () => {
  it("passes fetches through, with only git's own headers, and no CORS", async () => {
    const r = await worker.fetch!(
      new Request(`https://thrds.example${refs(ID)}`, {
        headers: { "Git-Protocol": "version=2", Cookie: "session=1", Authorization: "Bearer t", Origin: "https://elsewhere.example" },
      }) as never,
      env("alice"),
    );
    expect([r.status, await r.text(), Object.fromEntries(r.headers)]).toEqual([
      200,
      "0000",
      { "cache-control": "no-store", "content-type": "application/x-git-upload-pack-advertisement", "x-content-type-options": "nosniff" },
    ]);
    expect(asked.at(-1)).toEqual({
      method: "GET",
      url: `https://gist.github.com/${ID}.git/info/refs?service=git-upload-pack`,
      headers: { "git-protocol": "version=2", "user-agent": "git/thrds-viewer" },
    });
  });

  it("posts upload-pack requests through", async () => {
    const [status] = await get(`/git/${ID}.git/git-upload-pack`, env("alice"), {
      method: "POST",
      body: "0000",
      headers: { "Content-Type": "application/x-git-upload-pack-request" },
    });
    expect(status).toBe(200);
    expect(asked.at(-1)).toEqual({
      method: "POST",
      url: `https://gist.github.com/${ID}.git/git-upload-pack`,
      headers: { "content-type": "application/x-git-upload-pack-request", "user-agent": "git/thrds-viewer" },
    });
  });

  it.each([
    ["a push", `/git/${ID}.git/info/refs?service=git-receive-pack`, "GET"],
    ["no service", `/git/${ID}.git/info/refs`, "GET"],
    ["a POST to refs", refs(ID), "POST"],
    ["a GET of upload-pack", `/git/${ID}.git/git-upload-pack`, "GET"],
  ])("refuses %s", async (_, path, method) => {
    expect(await get(path, env("alice"), { method })).toEqual([405, { error: "only fetching is supported" }]);
    expect(asked.filter((a) => a.method !== "HEAD")).toEqual([]);
  });

  it("refuses writes to the API", async () => {
    expect(await get(`/g/${ID}/api/raw`, env("alice"), { method: "POST" })).toEqual([405, { error: "read-only" }]);
  });
});

/** gist.github.com's git, answered by `git upload-pack` on a local repo (protocol v2 too, as `listServerRefs` asks). */
const localGit =
  (dir: string): Upstream =>
  (path, init) => {
    const env = { ...process.env, GIT_PROTOCOL: new Headers(init.headers).get("Git-Protocol") ?? "" };
    const pkt = (s: string) => (s.length + 4).toString(16).padStart(4, "0") + s;
    const out = path.endsWith("/info/refs?service=git-upload-pack")
      ? Buffer.concat([
          Buffer.from(env.GIT_PROTOCOL ? "" : pkt("# service=git-upload-pack\n") + "0000"),
          execFileSync("git", ["upload-pack", "--stateless-rpc", "--advertise-refs", dir], { env }),
        ])
      : execFileSync("git", ["upload-pack", "--stateless-rpc", dir], { env, input: Buffer.from(init.body as Uint8Array) });
    return new Response(new Uint8Array(out), { headers: { "Content-Type": "application/x-git-upload-pack-result" } });
  };

describe("the API", () => {
  let dir: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const commit = (message: string, time: number) => {
    const who = { GIT_AUTHOR_NAME: "Alice", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "Alice", GIT_COMMITTER_EMAIL: "a@example.com" };
    execFileSync("git", ["commit", "-q", "-m", message], {
      cwd: dir,
      env: { ...process.env, ...who, GIT_AUTHOR_DATE: `@${time} +0000`, GIT_COMMITTER_DATE: `@${time} +0000` },
    });
    return git("rev-parse", "HEAD");
  };
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d, 0xff]);
  let c1: string;
  let c2: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "thrds-site-worker-"));
    git("init", "-q", "-b", "main");
    writeFileSync(join(dir, "thrds.yml"), "session_slug: digest\n");
    writeFileSync(join(dir, "a.md"), "Hello\n");
    git("add", ".");
    c1 = commit("thrds: init", 1000);
    writeFileSync(join(dir, "a.md"), "Hello, world\n");
    writeFileSync(join(dir, "img.png"), png);
    git("add", ".");
    c2 = commit("thrds: edit", 2000);
    upstream = localGit(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const call = (path: string, init?: RequestInit) =>
    worker.fetch!(new Request(`https://thrds.example/g/${ID}/api/${path}`, init) as never, env("alice"));

  it("sends the history, tagged by its head, and 304s a page that has it", async () => {
    const r = await call("raw");
    const raw = (await r.json()) as { session: string; me: string; revisions: { sha: string }[]; trees: Record<string, Record<string, string>> };
    expect([r.status, r.headers.get("ETag"), r.headers.get("Cache-Control")]).toEqual([200, `"${c2}"`, "no-cache"]);
    expect([raw.session, raw.me, raw.revisions.map((v) => v.sha), Object.keys(raw.trees[c2]!).sort()]).toEqual([
      "digest",
      "Alice",
      [c2, c1],
      ["a.md", "img.png", "thrds.yml"],
    ]);
    const again = await call("raw", { headers: { "If-None-Match": `"${c2}"` } });
    expect([again.status, again.headers.get("ETag"), await again.text()]).toEqual([304, `"${c2}"`, ""]);
  });

  it("304s the weak tag Cloudflare hands back once it has compressed the history, or any tag in a list", async () => {
    for (const tag of [`W/"${c2}"`, `"${c1}", W/"${c2}"`, "*"]) {
      const r = await call("raw", { headers: { "If-None-Match": tag } });
      expect([tag, r.status]).toEqual([tag, 304]);
    }
    const stale = await call("raw", { headers: { "If-None-Match": `W/"${c1}"` } });
    expect(stale.status).toBe(200);
  });

  it("asks GitHub for the head at most once a while, and clones once per head", async () => {
    await call("raw");
    await call("revisions");
    expect(asked.filter((a) => a.method !== "HEAD").length).toBe(4); // ls-refs (refs + command), then the clone's two
    writeFileSync(join(dir, "a.md"), "Bye\n");
    git("add", ".");
    const c3 = commit("thrds: bye", 3000);
    expect((await call("raw")).headers.get("ETag")).toBe(`"${c2}"`);
    for (const k of [...cache.keys()].filter((k) => k.includes("/head/"))) cache.delete(k);
    expect((await call("raw")).headers.get("ETag")).toBe(`"${c3}"`);
  });

  it("sends files at a commit, sandboxed, cached for good only when named by sha", async () => {
    const r = await call(`blob/${c2}/img.png`);
    expect([r.status, new Uint8Array(await r.arrayBuffer()), Object.fromEntries(r.headers)]).toEqual([
      200,
      png,
      {
        "cache-control": "public, max-age=31536000, immutable",
        "content-security-policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
        "content-type": "image/png",
        "x-content-type-options": "nosniff",
      },
    ]);
    const head = await call("blob/HEAD/a.md");
    expect([head.status, await head.text(), head.headers.get("Cache-Control"), head.headers.get("Content-Type")]).toEqual([
      200,
      "Hello, world\n",
      "no-store",
      "text/markdown; charset=utf-8",
    ]);
    const missing = await call(`blob/${c1}/img.png`);
    expect([missing.status, await missing.json()]).toEqual([404, { error: `no file img.png at ${c1}` }]);
  });

  it("computes diffs, cached for good only when named by sha", async () => {
    const cacheOf = async (path: string) => {
      const r = await call(path);
      return [r.status, r.headers.get("Cache-Control")];
    };
    expect(await cacheOf(`diff?a=${c1}&b=${c2}`)).toEqual([200, "public, max-age=31536000, immutable"]);
    expect(await cacheOf(`diff?b=${c2.slice(0, 7)}`)).toEqual([200, "public, max-age=31536000, immutable"]);
    expect(await cacheOf(`diff?a=${c1}&b=HEAD`)).toEqual([200, "no-store"]);
    expect(await cacheOf(`lines?a=${c1}&b=${c2}`)).toEqual([200, "public, max-age=31536000, immutable"]);
    expect(await cacheOf(`messages/${c2}`)).toEqual([200, "public, max-age=31536000, immutable"]);
    const slug = ((await (await call(`messages/${c2}`)).json()) as { threads: { slug: string }[] }).threads[0]!.slug;
    expect(await cacheOf(`history?sha=${c1}&slug=${slug}&i=0`)).toEqual([200, "no-store"]);
  });

  it("names what it can't answer", async () => {
    const body = async (path: string) => {
      const r = await call(path);
      return [r.status, await r.json()];
    };
    expect(await body("diff")).toEqual([400, { error: "missing b" }]);
    expect(await body(`history?sha=${c2}&slug=nope&i=0`)).toEqual([400, { error: `no message nope [0] at ${c2.slice(0, 7)}` }]);
    expect(await body("diff?b=deadbeef")).toEqual([404, { error: "not a revision: deadbeef" }]);
    expect(await body("nope")).toEqual([404, { error: "no endpoint /api/nope" }]);
  });
});
