#!/usr/bin/env node
// The hosted viewer (`site/`): a Worker (`site/src/worker.ts`) serving a page (`site/src/page.tsx`) that shows a gist's
// history. One deployment per org, each described by `site/deployments/<name>.json`:
//
//   { "workerName": "thrds-oa", "domain": "thrds.oa.dev", "owners": ["login", …], "rateLimit": {…}, "port": 3192 }
//
// `domain` (a custom domain on a zone in the same Cloudflare account) is left out for local-only deployments; `owners`
// are the GitHub logins whose gists it shows (`*`: any); `rateLimit` is `{namespaceId, limit, period}` per client IP;
// `port` is `wrangler dev`'s. The Cloudflare account and credentials come from the environment, never from these files:
// `CLOUDFLARE_ACCOUNT_ID_<NAME>` and `CLOUDFLARE_API_TOKEN_<NAME>` (e.g. `_OA`, since each org is its own account), else
// the unsuffixed `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN`.
//
//   node scripts/site.mjs build            # the page, into site/dist/
//   node scripts/site.mjs config <name>    # site/deployments/generated/<name>/wrangler.json
//   node scripts/site.mjs dev [name]       # build, then `wrangler dev` (default deployment: `dev`)
//   node scripts/site.mjs deploy <name>    # build, then `wrangler deploy`
//   node scripts/site.mjs tail <name> […]  # `wrangler tail` its Worker (extra args pass through, e.g. `--format json`)
import { spawnSync } from "node:child_process";
import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const site = resolve(root, "site");
const dist = resolve(site, "dist");

async function build() {
  await mkdir(dist, { recursive: true });
  const { metafile } = await esbuild({
    entryPoints: [resolve(site, "src/page.tsx")],
    bundle: true,
    minify: true,
    format: "iife",
    target: "es2022",
    jsx: "automatic",
    inject: [resolve(site, "src/buffer.ts")],
    define: { "process.env.NODE_ENV": '"production"' },
    outfile: resolve(dist, "page.js"),
    legalComments: "none",
    metafile: true,
  });
  const [, { bytes }] = Object.entries(metafile.outputs).find(([f]) => f.endsWith("page.js"));
  await copyFile(resolve(site, "index.html"), resolve(dist, "index.html"));
  await cp(resolve(site, "public"), dist, { recursive: true });
  console.error(`site/dist/page.js: ${(bytes / 1024).toFixed(0)} KB`);
}

async function config(name) {
  const d = JSON.parse(await readFile(resolve(site, "deployments", `${name}.json`), "utf8"));
  const w = {
    $schema: resolve(root, "node_modules/wrangler/config-schema.json"),
    name: d.workerName,
    main: resolve(site, "src/worker.ts"),
    compatibility_date: "2026-12-01",
    compatibility_flags: ["nodejs_compat"],
    assets: {
      directory: dist,
      binding: "ASSETS",
      not_found_handling: "single-page-application",
      run_worker_first: ["/git/*", "/g/*/api/*"],
    },
    vars: { OWNERS: d.owners.join(",") },
    ratelimits: d.rateLimit
      ? [{ name: "LIMIT", namespace_id: d.rateLimit.namespaceId, simple: { limit: d.rateLimit.limit, period: d.rateLimit.period } }]
      : undefined,
    observability: { enabled: true },
    ...(d.domain ? { routes: [{ pattern: d.domain, custom_domain: true }], workers_dev: false, preview_urls: false } : {}),
    ...(d.port ? { dev: { port: d.port, ip: "0.0.0.0" } } : {}),
  };
  const out = resolve(site, "deployments/generated", name, "wrangler.json");
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(w, null, 2) + "\n");
  return out;
}

/** The environment for deployment `name`: its own Cloudflare account and token, when it has them. */
function cloudflareEnv(name) {
  const suffix = name.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const env = { ...process.env };
  for (const v of ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"]) {
    if (process.env[`${v}_${suffix}`]) env[v] = process.env[`${v}_${suffix}`];
  }
  return env;
}

function wrangler(name, ...args) {
  const r = spawnSync(resolve(root, "node_modules/.bin/wrangler"), args, { stdio: "inherit", cwd: root, env: cloudflareEnv(name) });
  process.exit(r.status ?? 1);
}

const [cmd, name, ...rest] = process.argv.slice(2);
if (cmd === "build") await build();
else if (cmd === "config" && name) console.log(await config(name));
else if (cmd === "dev") {
  await build();
  wrangler(name ?? "dev", "dev", "-c", await config(name ?? "dev"));
} else if (cmd === "deploy" && name) {
  await build();
  wrangler(name, "deploy", "-c", await config(name));
} else if (cmd === "tail" && name) {
  wrangler(name, "tail", "-c", await config(name), ...rest);
} else {
  console.error("usage: site.mjs build | config <name> | dev [name] | deploy <name> | tail <name> [wrangler args…]");
  process.exit(2);
}
