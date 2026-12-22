#!/usr/bin/env node
// The hosted viewer (`site/`): a Worker (`site/src/worker.ts`) serving a page (`site/src/page.tsx`) that shows a gist's
// history. One deployment per org, each described by `site/deployments/<name>.json`:
//
//   { "workerName": "thrds-oa", "domain": "thrds.oa.dev", "owners": ["login", …], "rateLimit": {…}, "port": 3192 }
//
// `domain` (a custom domain on a zone in the same Cloudflare account) is left out for local-only deployments; `owners`
// are the GitHub logins whose gists it shows (`*`: any); `rateLimit` is `{namespaceId, limit, period}` per client IP;
// `port` is `wrangler dev`'s. The Cloudflare account comes from `CLOUDFLARE_ACCOUNT_ID` (and the credentials from
// `CLOUDFLARE_API_TOKEN`), never from these files.
//
//   node scripts/site.mjs build            # the page, into site/dist/
//   node scripts/site.mjs config <name>    # site/deployments/generated/<name>/wrangler.json
//   node scripts/site.mjs dev [name]       # build, then `wrangler dev` (default deployment: `dev`)
//   node scripts/site.mjs deploy <name>    # build, then `wrangler deploy`
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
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

function wrangler(...args) {
  const r = spawnSync(resolve(root, "node_modules/.bin/wrangler"), args, { stdio: "inherit", cwd: root });
  process.exit(r.status ?? 1);
}

const [cmd, name] = process.argv.slice(2);
if (cmd === "build") await build();
else if (cmd === "config" && name) console.log(await config(name));
else if (cmd === "dev") {
  await build();
  wrangler("dev", "-c", await config(name ?? "dev"));
} else if (cmd === "deploy" && name) {
  await build();
  wrangler("deploy", "-c", await config(name));
} else {
  console.error("usage: site.mjs build | config <name> | dev [name] | deploy <name>");
  process.exit(2);
}
