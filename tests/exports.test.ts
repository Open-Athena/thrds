import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as index from "../src/index";

const src = new URL("../src/", import.meta.url);

describe("package exports", () => {
  it("every class, function and const that src/index.ts names is exported at runtime, not only as a type", () => {
    const text = readFileSync(new URL("index.ts", src), "utf8");
    const named = new Set(text.match(/[A-Za-z_$][\w$]*/g));
    const modules = [...new Set([...text.matchAll(/from "\.\/([\w/-]+)"/g)].map((m) => m[1]!))];
    const values = modules.flatMap((m) =>
      [...readFileSync(new URL(`${m}.ts`, src), "utf8").matchAll(/^export (?:async )?(?:class|function\*?|const|let) ([A-Za-z_$][\w$]*)/gm)].map((x) => x[1]!),
    );
    const missing = [...new Set(values)].filter((n) => named.has(n) && !(n in index)).sort();
    expect(missing).toEqual([]);
  });
});
