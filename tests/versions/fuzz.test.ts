/**
 * The xdiff port and rename scoring against git, on a seeded random corpus (`tests/fixtures/versions-fuzz.json`):
 * hunks as `git diff --no-index` prints them, renames as `git diff -M` pairs and scores them; and the Python engine's
 * `message_diff` on random message pairs, at the default thresholds and others. Recorded once by the Python fixture
 * generator, retired with the Python diff (2026-12-22); the git cases stay an outside oracle.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseBlocks } from "../../src/versions/blocks.js";
import { DEFAULTS, Differ, type Message, type Thresholds } from "../../src/versions/diff.js";
import { hunks } from "../../src/versions/lines.js";
import { detectRenames } from "../../src/versions/renames.js";

interface Fuzz {
  pairs: { a: string; b: string; hunks: string }[];
  renames: {
    a: Record<string, string>;
    b: Record<string, string>;
    blobs: Record<string, string>;
    renames: { from: string; to: string; similarity: number }[];
  };
  messages: { options: Partial<Thresholds> | null; a: string; b: string; ws: boolean; diff: unknown }[];
}

const fuzz = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "versions-fuzz.json"), "utf8")) as Fuzz;

describe("hunks", () => {
  it.each(fuzz.pairs.map((p, i) => [i, p] as const))("pair %i", (_, p) => {
    expect(hunks(p.a, p.b)).toBe(p.hunks);
  });

  it("no newline at end of file", () => {
    expect(hunks("a\nb\n", "a\nb").split("\n")).toEqual([
      "@@ -1,2 +1,2 @@",
      " a",
      "-b",
      "+b",
      "\\ No newline at end of file",
      "",
    ]);
  });
});

it("renames", () => {
  const { a, b, blobs, renames } = fuzz.renames;
  expect(detectRenames(a, b, (id) => blobs[id]!)).toEqual(renames);
});

describe("message diffs", () => {
  const message = (md: string): Message => ({ md, blocks: parseBlocks(md), sender: null, icon: null, ids: [] });
  it.each(fuzz.messages.map((m, i) => [i, m.options ? JSON.stringify(m.options) : "defaults", m.ws ? "ws" : "", m] as const))("%i %s %s", (_, _o, _w, m) => {
    const differ = new Differ({ ...DEFAULTS, ...m.options });
    expect(JSON.parse(JSON.stringify(differ.messageDiff(message(m.a), message(m.b), m.ws)))).toEqual(m.diff);
  });
});
