// Bundles the version viewer (`src/version-view/main.tsx`, React and its other deps included) into `dist/versions/`,
// with its HTML shells (a session's viewer, and `thrds ui`'s list of sessions), and the engine's command (`src/versions/cli.ts`, for `node`) as `engine.mjs` beside it. The
// Python package vendors that directory for `slck versions` (`thrds/versions_view/`). Not part of `build`: it isn't an
// npm export.
import { copyFile, mkdir } from "node:fs/promises";
import { build } from "esbuild";

const out = "dist/versions";
await mkdir(out, { recursive: true });
await build({
  entryPoints: ["src/version-view/local.tsx"],
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2022",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  outfile: `${out}/versions.js`,
  legalComments: "none",
});
await copyFile("src/version-view/index.html", `${out}/index.html`);
await copyFile("src/version-view/sessions.html", `${out}/sessions.html`);
await build({
  entryPoints: ["src/versions/cli.ts"],
  bundle: true,
  minify: true,
  platform: "node",
  format: "esm",
  target: "node18",
  // `yaml` is CommonJS and `require`s node builtins, which an ES module bundle can't without this.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  outfile: `${out}/engine.mjs`,
  legalComments: "none",
});
