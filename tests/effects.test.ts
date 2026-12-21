/**
 * An effect callback with an expression body returns that expression, and React keeps any return value as the
 * effect's cleanup. `useEffect(() => el.scrollIntoView(), [b])` crashed the version viewer on Chrome 159, whose
 * `scrollIntoView` returns a Promise: React called it on the next change of `b` ("c is not a function"). TypeScript
 * can't catch it, since `lib.dom` still types `scrollIntoView` as `void`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = new URL("../src/", import.meta.url).pathname;

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );

describe("effects", () => {
  it("every effect callback in src/ has a block body", () => {
    const expressionBodied = sources(SRC).flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, i) => (/use(Layout)?Effect\(\s*\(\)\s*=>\s*[^{\s]/.test(line) ? [`${path.slice(SRC.length)}:${i + 1}`] : [])),
    );
    expect(expressionBodied).toEqual([]);
  });
});
