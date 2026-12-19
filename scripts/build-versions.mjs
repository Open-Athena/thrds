// Bundles the version viewer (`src/version-view/main.tsx`, React and its other deps included) into `dist/versions/`,
// with its HTML shell. The Python package vendors that directory for `slck versions` (`thrds/versions_view/`). Not
// part of `build`: it isn't an npm export.
import { copyFile, mkdir } from "node:fs/promises";
import { build } from "esbuild";

const out = "dist/versions";
await mkdir(out, { recursive: true });
await build({
  entryPoints: ["src/version-view/main.tsx"],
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
