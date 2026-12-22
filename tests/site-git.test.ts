/**
 * The hosted viewer's git side (`site/src/git.ts`, `memfs.ts`): a gist's history as the engine reads it, from an
 * isomorphic-git clone. The "gist" here is a local repo, served by `git upload-pack` behind isomorphic-git's
 * `HttpClient` interface, so clones, fetches and rewritten histories run offline.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitHttpRequest, GitHttpResponse, HttpClient } from "isomorphic-git";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { blobText, fileAt, gistId, latin1Bytes, rawFromRepo, slugOf, subject, sync } from "../site/src/git.js";
import { memfs } from "../site/src/memfs.js";
import type { Raw } from "../src/version-view/data.js";

describe("subject", () => {
  it.each([
    ["one line", "one line"],
    ["first\nsecond\n", "first second"],
    ["\n\n  lead\nmore\n\nbody\n", "lead more"],
    ["a\n  \nb", "a"],
  ])("%j → %j", (message, want) => expect(subject(message)).toBe(want));
});

describe("blobs", () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);

  it("decode NUL-holding blobs as Latin-1, byte for byte", () => {
    const text = blobText(bytes);
    expect(text.length).toBe(256);
    expect(latin1Bytes(text)).toEqual(bytes);
  });

  it("decode text as UTF-8", () => {
    expect(blobText(new TextEncoder().encode("é 😀"))).toBe("é 😀");
  });

  const raw = {
    session: "s",
    me: null,
    docHint: null,
    revisions: [],
    trees: { c1: { "img.png": "b1", "a.md": "b2" } },
    blobs: { b1: blobText(bytes), b2: "é\n" },
  } satisfies Raw;

  it("read a file at a commit as bytes, typed by extension", () => {
    expect(fileAt(raw, "c1", "img.png")).toEqual({ oid: "b1", bytes, type: "image/png" });
    expect(fileAt(raw, "c1", "a.md")).toEqual({ oid: "b2", bytes: new TextEncoder().encode("é\n"), type: "text/markdown; charset=utf-8" });
    expect([fileAt(raw, "c1", "b.md"), fileAt(raw, "c2", "a.md")]).toEqual([null, null]);
  });
});

describe("gistId", () => {
  const id = "267b12b99b123da9e113735ce5996e76";
  it.each([
    [id, id],
    [`https://gist.github.com/someone/${id}`, id],
    [`https://gist.github.com/${id}`, id],
    [`https://gist.github.com/someone/${id}/`, id],
    [`https://gist.github.com/someone/${id}#file-a-md`, id],
    [`https://gist.github.com/${id}.git`, id],
    [`git@gist.github.com:${id}.git`, id],
    [`  ${id}\n`, id],
    ["0123456789abcdef0123", "0123456789abcdef0123"],
    ["https://github.com/someone/repo", null],
    [`${id}0`, null],
    [id.toUpperCase(), null],
  ])("%j → %j", (input, want) => expect(gistId(input)).toBe(want));
});

describe("slugOf", () => {
  const raw = (yml?: string): Raw => ({
    session: "s",
    me: null,
    docHint: null,
    revisions: [],
    trees: { c: yml === undefined ? {} : { "thrds.yml": "y" } },
    blobs: yml === undefined ? {} : { y: yml },
  });
  it.each([
    ["session_id: x\nsession_slug: weekly-digest\n", "weekly-digest"],
    ["session_slug: ''\n", null],
    ["session_slug: [a\n", null],
    ["- a list\n", null],
    [undefined, null],
  ])("%j → %j", (yml, want) => expect(slugOf(raw(yml), "c")).toBe(want));
});

/** isomorphic-git's HTTP, answered by `git upload-pack` on a local repo: a gist that never leaves the machine. */
function localHttp(dir: string): HttpClient {
  const pkt = (s: string) => (s.length + 4).toString(16).padStart(4, "0") + s;
  return {
    async request({ url, method, body }: GitHttpRequest): Promise<GitHttpResponse> {
      let out: Buffer;
      if (method === "GET") {
        const refs = execFileSync("git", ["upload-pack", "--stateless-rpc", "--advertise-refs", dir]);
        out = Buffer.concat([Buffer.from(pkt("# service=git-upload-pack\n") + "0000"), refs]);
      } else {
        const chunks: Uint8Array[] = [];
        for await (const c of body ?? []) chunks.push(c);
        out = execFileSync("git", ["upload-pack", "--stateless-rpc", dir], { input: Buffer.concat(chunks) });
      }
      const chunk = new Uint8Array(out);
      return { url, method, statusCode: 200, statusMessage: "OK", headers: {}, body: (async function* () { yield chunk; })() };
    },
  };
}

describe("a gist's history, cloned and fetched", () => {
  let dir: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const commit = (message: string, time: number, author = "Alice") => {
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: author,
      GIT_AUTHOR_EMAIL: "a@example.com",
      GIT_COMMITTER_NAME: "Bot",
      GIT_COMMITTER_EMAIL: "b@example.com",
      GIT_AUTHOR_DATE: `@${time - 5} +0000`,
      GIT_COMMITTER_DATE: `@${time} +0000`,
    };
    execFileSync("git", ["commit", "-q", "-m", message], { cwd: dir, env });
    return git("rev-parse", "HEAD");
  };
  const oid = (file: string) => git("hash-object", file);
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d, 0xff]);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "thrds-site-git-"));
    git("init", "-q", "-b", "main");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reads every commit's top-level files, newest first, named by thrds.yml", async () => {
    writeFileSync(join(dir, "a.md"), "# One\n");
    writeFileSync(join(dir, "thrds.yml"), "session_slug: digest\n");
    git("add", ".");
    const c1 = commit("thrds: init\n\nbody text", 1000);
    const [a1, yml] = [oid("a.md"), oid("thrds.yml")];
    writeFileSync(join(dir, "a.md"), "# Two\n");
    writeFileSync(join(dir, "img.png"), png);
    execFileSync("mkdir", ["sub"], { cwd: dir });
    writeFileSync(join(dir, "sub", "x.md"), "nested\n");
    execFileSync("ln", ["-s", "a.md", "link.md"], { cwd: dir });
    git("add", ".");
    const c2 = commit("thrds: edit\nwrapped", 2000, "Bob");
    const [a2, img] = [oid("a.md"), oid("img.png")];

    const repo = { fs: memfs(), dir: "/gist" };
    expect(await sync(repo, localHttp(dir), "http://gist/x.git")).toBe(c2);
    expect(await rawFromRepo(repo, "gist x")).toEqual({
      session: "digest",
      me: "Bob",
      docHint: null,
      revisions: [
        { sha: c2, parent: c1, time: 2000, author: "Bob", message: "thrds: edit wrapped", refs: ["HEAD"] },
        { sha: c1, parent: null, time: 1000, author: "Alice", message: "thrds: init", refs: [] },
      ],
      trees: {
        [c2]: { "a.md": a2, "img.png": img, "thrds.yml": yml },
        [c1]: { "a.md": a1, "thrds.yml": yml },
      },
      blobs: { [a2]: "# Two\n", [img]: blobText(png), [yml]: "session_slug: digest\n", [a1]: "# One\n" },
    });
  });

  it("fetches new commits, and follows a rewritten history", async () => {
    writeFileSync(join(dir, "a.md"), "1\n");
    git("add", ".");
    const c1 = commit("one", 1000);
    const repo = { fs: memfs(), dir: "/gist" };
    const http = localHttp(dir);
    const shas = async () => (await rawFromRepo(repo, "gist x")).revisions.map((r) => r.sha);

    expect(await sync(repo, http, "http://gist/x.git")).toBe(c1);
    writeFileSync(join(dir, "a.md"), "2\n");
    git("add", ".");
    const c2 = commit("two", 2000);
    expect(await sync(repo, http, "http://gist/x.git")).toBe(c2);
    expect(await shas()).toEqual([c2, c1]);

    git("reset", "-q", "--hard", c1);
    writeFileSync(join(dir, "a.md"), "2'\n");
    git("add", ".");
    const c2b = commit("two, amended", 3000);
    expect(await sync(repo, http, "http://gist/x.git")).toBe(c2b);
    expect(await shas()).toEqual([c2b, c1]);
    const raw = await rawFromRepo(repo, "gist x");
    expect(raw.session).toBe("gist x");
  });
});
