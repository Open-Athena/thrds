/**
 * The hosted viewer's page: `/` asks for a gist, `/g/<id>` shows its history with the same viewer `slck versions`
 * serves. Where the history and the diffs come from is `?src`:
 *
 * - `git` (default): the page clones the gist into IndexedDB (through the Worker's `/git/` endpoints, since
 *   gist.github.com sends no CORS headers) and computes everything itself. A later visit fetches only new commits.
 * - `raw`: the Worker clones and sends the history (`/g/<id>/api/raw`); the page computes.
 * - `api`: the Worker clones and computes; the page fetches JSON.
 */
import LightningFS from "@isomorphic-git/lightning-fs";
import type { PromiseFsClient } from "isomorphic-git";
import http from "isomorphic-git/http/web";
import { engineApi, httpApi, rawLoader, serverBlobs, type Api, type Raw, type RawLoader } from "../../src/version-view/data.js";
import { mount } from "../../src/version-view/main.js";
import { fileAt, GIST_ID, gistId, rawFromRepo, sync } from "./git.js";

/** How often the page asks the gist for new commits (the viewer polls far more often, for a local server's 304s). */
const FETCH_EVERY_MS = 30_000;

/** The gist's history from a clone in IndexedDB: `null` (unchanged) between fetches, and when a fetch found nothing
 * new. */
function gitLoader(id: string): RawLoader {
  const repo = { fs: new LightningFS("thrds-gists") as unknown as PromiseFsClient, dir: `/${id}` };
  let head: string | null = null;
  let last = 0;
  return async () => {
    if (head !== null && Date.now() - last < FETCH_EVERY_MS) return null;
    last = Date.now();
    const h = await sync(repo, http, `${location.origin}/git/${id}.git`);
    if (h === head) return null;
    head = h;
    return rawFromRepo(repo, `gist ${id.slice(0, 7)}`, h);
  };
}

/** Images from the history in hand, as object URLs (one per blob, kept for the page's life). */
function localBlobs(): (sha: string, file: string, raw: Raw | null) => string {
  const urls = new Map<string, string>();
  return (sha, file, raw) => {
    const f = raw === null ? null : fileAt(raw, sha, file);
    if (f === null) return "";
    let url = urls.get(f.oid);
    if (url === undefined) {
      url = URL.createObjectURL(new Blob([f.bytes], { type: f.type }));
      urls.set(f.oid, url);
    }
    return url;
  };
}

function source(id: string, src: string | null): Api {
  const base = `/g/${id}`;
  if (src === "api") return httpApi(base);
  if (src === "raw") return engineApi(rawLoader(base), serverBlobs(base));
  return engineApi(gitLoader(id), localBlobs());
}

function landing(root: HTMLElement): void {
  document.title = "thrds: versions";
  root.innerHTML = `
    <main class="tvl">
      <h1>thrds: a session's versions</h1>
      <p>Every <a href="https://github.com/Open-Athena/thrds">thrds</a> session is a git repo, mirrored to a gist. Paste one to see its history: each revision rendered as Slack shows it, with what changed.</p>
      <form><input name="gist" placeholder="https://gist.github.com/…/… or a gist id" autofocus size="60"> <button>View</button></form>
      <p class="tvl-err" hidden></p>
      <p class="tvl-note">Secret gists are readable by anyone who has their id or URL, so this viewer shows nothing their link doesn't already. Nothing is stored here: your browser keeps its own copy of the gists you view.</p>
    </main>`;
  const form = root.querySelector("form")!;
  const err = root.querySelector<HTMLElement>(".tvl-err")!;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const id = gistId(new FormData(form).get("gist") as string);
    if (id === null) {
      err.hidden = false;
      err.textContent = "That isn't a gist URL or id.";
      return;
    }
    location.assign(`/g/${id}`);
  });
}

const root = document.getElementById("root")!;
const m = location.pathname.match(/^\/g\/([^/]+)\/?$/);
if (m && GIST_ID.test(m[1]!)) mount(source(m[1]!, new URLSearchParams(location.search).get("src")), root);
else landing(root);
