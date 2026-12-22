/** The engine's own addition: with `scores`, edited prose blocks and word-paired removed/added blocks carry `sim`. */
import { describe, expect, it } from "vitest";
import { parseBlocks } from "../../src/versions/blocks.js";
import { DEFAULTS, Differ, type Message } from "../../src/versions/diff.js";

const message = (md: string): Message => ({ md, blocks: parseBlocks(md), sender: null, icon: null, ids: [] });

const sims = (d: Record<string, unknown>) =>
  (d.blocks as Record<string, unknown>[]).map(({ op, sim, words }) => ({ op, sim, words: words !== undefined }));

describe("scores", () => {
  const a = message("- one two three four\n\nalpha beta gamma delta\n\nunchanged here");
  const b = message("- one two three five\n\nalpha zeta eta theta\n\nunchanged here");

  it("is off by default", () => {
    expect(sims(new Differ().messageDiff(a, b))).toEqual([
      { op: "edit", sim: undefined, words: false },
      { op: "del", sim: undefined, words: true },
      { op: "ins", sim: undefined, words: true },
      { op: "same", sim: undefined, words: false },
    ]);
  });

  it("adds each edit's and word pair's similarity", () => {
    expect(sims(new Differ({ ...DEFAULTS, scores: true }).messageDiff(a, b))).toEqual([
      { op: "edit", sim: 0.75, words: false },
      { op: "del", sim: 0.25, words: true },
      { op: "ins", sim: 0.25, words: true },
      { op: "same", sim: undefined, words: false },
    ]);
  });

  it("follows the thresholds", () => {
    const merged = new Differ({ ...DEFAULTS, merge: 0.25, scores: true }).messageDiff(a, b);
    expect(sims(merged)).toEqual([
      { op: "edit", sim: 0.75, words: false },
      { op: "edit", sim: 0.25, words: false },
      { op: "same", sim: undefined, words: false },
    ]);
    const unpaired = new Differ({ ...DEFAULTS, pair: 0.3, scores: true }).messageDiff(a, b);
    expect(sims(unpaired)).toEqual([
      { op: "edit", sim: 0.75, words: false },
      { op: "del", sim: undefined, words: false },
      { op: "ins", sim: undefined, words: false },
      { op: "same", sim: undefined, words: false },
    ]);
  });
});
