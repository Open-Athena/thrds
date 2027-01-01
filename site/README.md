# The hosted version viewer

The viewer `slck versions` serves locally, hosted for a session's gist: `https://<domain>/g/<gist id>` shows the session's history, each revision rendered as Slack shows it, with what changed. `/` takes a pasted gist URL, id, or `git@gist.github.com:<id>.git` remote.

It's one Cloudflare Worker with static assets, deployed once per org. Each deployment shows only gists owned by the GitHub logins it lists.

## Where the history and diffs come from

The page picks with `?src`:

| `src` | clone | compute | notes |
|---|---|---|---|
| `git` (default) | the page, into IndexedDB | the page | A later visit fetches only new commits. The Worker only passes git through. |
| `raw` | the Worker, in memory | the page | `GET /g/<id>/api/raw`, revalidated by `ETag` (the head commit), so polls are 304s. |
| `api` | the Worker | the Worker | `GET /g/<id>/api/{revisions,diff,lines,history,messages/<sha>,blob/<sha>/<file>}`. |

All three use the same engine (`src/versions/`) and the same raw history shape as `slck versions`' `/api/raw`.

The Worker's clone and compute cost CPU time. The default `git` mode costs it almost none.

## Routes and posture

- `GET /git/<id>.git/info/refs?service=git-upload-pack` and `POST /git/<id>.git/git-upload-pack` relay to gist.github.com. That host sends no CORS headers, so the page can't fetch it directly.
  - Fetches only: pushes and other services get a 405.
  - Only `Content-Type`, `Accept` and `Git-Protocol` are forwarded. Cookies and credentials are not.
- The gate on every gist route:
  - The id must be 20 or 32 bytes of hex.
  - Each client IP is rate-limited (the `LIMIT` binding).
  - The gist's owner must be in `OWNERS`. The owner comes from where `gist.github.com/<id>` redirects, with no token, and is cached for good.
- No CORS headers, so other sites can't use the Worker as a proxy.
- Files from a gist (`/api/blob/…`) go out with `nosniff` and a sandboxing CSP, so an SVG opened directly runs no script on this origin.
- Responses are cached for good only when every revision they read was named by its sha.
  - `history` follows a message on to HEAD, so it is never cached.
  - The gist's head is looked up at most every 10 seconds per data center.

## Deployments

`site/deployments/<name>.json`:

```json
{
  "workerName": "thrds-oa",
  "domain": "thrds.oa.dev",
  "owners": ["login"],
  "rateLimit": { "namespaceId": "7301", "limit": 120, "period": 60 }
}
```

- `domain` is a custom domain on a zone in the same Cloudflare account. Leave it out for a local-only deployment (`dev.json`, which allows any owner with `"*"`).
- `port` sets `wrangler dev`'s port.
- The account and credentials come from the environment, never from these files: `CLOUDFLARE_ACCOUNT_ID_<NAME>` and `CLOUDFLARE_API_TOKEN_<NAME>` (e.g. `_OA`, since each org is its own Cloudflare account), else the unsuffixed `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN`. The token needs Workers Scripts: Edit on the account and Workers Routes: Edit on the domain's zone.

```bash
pnpm site build            # the page, into site/dist/
pnpm site dev [name]       # build, then wrangler dev (default: dev, on port 3192)
pnpm site deploy <name>    # build, then wrangler deploy
pnpm site config <name>    # just write site/deployments/generated/<name>/wrangler.json
pnpm site tail <name> […]  # wrangler tail its Worker (e.g. --format json: each request's cpuTime and wallTime)
```

## Layout

- `src/worker.ts`: the Worker.
- `src/page.tsx`: the page. It mounts `src/version-view/main.tsx`'s viewer over one of the three sources.
- `src/git.ts`: a gist's raw history from an isomorphic-git clone, shared by the page and the Worker.
- `src/memfs.ts`: the Worker's in-memory filesystem.
- `src/buffer.ts`: the `Buffer` polyfill isomorphic-git needs in browsers.
- `public/`: static files the build copies into `dist/` beside the page (`favicon.svg`: a message and its replies, on one thread).
- `tests/site-git.test.ts` and `tests/site-worker.test.ts` (at the repo root): run offline against local repos served by `git upload-pack`.
