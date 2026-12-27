/** Blocks that move between a thread's messages (`Differ.crossMoves`): a split, a merge, a paragraph moved (and edited)
 * from one reply to another. */
import { describe, expect, it } from "vitest";
import { parseBlocks } from "../../src/versions/blocks.js";
import { changesOf } from "../../src/versions/changes.js";
import { Differ, type Message, type SnapThread } from "../../src/versions/diff.js";

const message = (md: string): Message => ({ md, blocks: parseBlocks(md), sender: null, icon: null, ids: [] });
const thread = (...mds: string[]): SnapThread => ({ slug: "t", index: 1, file: "01-t.md", messages: mds.map(message), state: "draft", target: null, error: null });

/** Each message's op and sides, and its blocks' ops, moves, and whether they carry word highlights. */
const moves = (a: SnapThread, b: SnapThread) =>
  (new Differ().threadDiff(a, b).messages as Record<string, unknown>[]).map((m) => ({
    op: m.op,
    at: [m.a, m.b],
    blocks: (m.blocks as Record<string, unknown>[]).map(({ op, movedTo, movedFrom, words }) => ({
      op,
      ...(movedTo === undefined ? {} : { movedTo }),
      ...(movedFrom === undefined ? {} : { movedFrom }),
      ...(words === undefined ? {} : { words: true }),
    })),
  }));

const OP = "Intro paragraph that stays put.\n\nA second paragraph, also staying.";
const NEXT = "The next reply, with enough words of its own to pair as one edited message.";
const NOTE = "I sent you an invite, so the bus factor is now above one.";

describe("blocks moved between messages", () => {
  it("a paragraph split off into a new reply moves there", () => {
    expect(moves(thread(`${OP}\n\n${NOTE}`, "Next reply."), thread(OP, NOTE, "Next reply."))).toEqual([
      { op: "edit", at: [0, 0], blocks: [{ op: "same" }, { op: "same" }, { op: "del", movedTo: 1 }] },
      { op: "ins", at: [null, 1], blocks: [{ op: "ins", movedFrom: 0 }] },
      { op: "same", at: [1, 2], blocks: [{ op: "same" }] },
    ]);
  });

  it("a reply merged into the one before moves into it", () => {
    const first = "The first reply, which says rather more than the short note that follows it does.";
    expect(moves(thread(first, NOTE), thread(`${first}\n\n${NOTE}`))).toEqual([
      { op: "edit", at: [0, 0], blocks: [{ op: "same" }, { op: "ins", movedFrom: 1 }] },
      { op: "del", at: [1, null], blocks: [{ op: "del", movedTo: 0 }] },
    ]);
  });

  it("a paragraph moved and edited carries its words; one too changed to pair stays removed and added", () => {
    const edited = "I sent you an invite, so the bus factor is now above one. Ask me for one too.";
    const other = "Something else entirely, with no words in common at all.";
    expect([
      moves(thread(`${OP}\n\n${NOTE}`, "Next reply."), thread(OP, edited, "Next reply.")),
      moves(thread(`${OP}\n\n${NOTE}`, "Next reply."), thread(OP, other, "Next reply.")),
    ]).toEqual([
      [
        { op: "edit", at: [0, 0], blocks: [{ op: "same" }, { op: "same" }, { op: "del", movedTo: 1, words: true }] },
        { op: "ins", at: [null, 1], blocks: [{ op: "ins", movedFrom: 0, words: true }] },
        { op: "same", at: [1, 2], blocks: [{ op: "same" }] },
      ],
      [
        { op: "edit", at: [0, 0], blocks: [{ op: "same" }, { op: "same" }, { op: "del" }] },
        { op: "ins", at: [null, 1], blocks: [{ op: "ins" }] },
        { op: "same", at: [1, 2], blocks: [{ op: "same" }] },
      ],
    ]);
  });
});

describe("what isn't a move", () => {
  it("a line rewritten in place, or two short lines that share half their words", () => {
    const a = thread("Weekly usage.", "Training ran 900 GPU-h.", "Eval ran 334 GPU-h.");
    const b = thread("Weekly usage.", "Training ran 950 GPU-h, most of it on the new queue.", "Eval ran 334 GPU-h.", "Sweeps ran 61 GPU-h.");
    expect(moves(a, b)).toEqual([
      { op: "same", at: [0, 0], blocks: [{ op: "same" }] },
      { op: "del", at: [1, null], blocks: [{ op: "del" }] },
      { op: "ins", at: [null, 1], blocks: [{ op: "ins" }] },
      { op: "same", at: [2, 2], blocks: [{ op: "same" }] },
      { op: "ins", at: [null, 3], blocks: [{ op: "ins" }] },
    ]);
  });
});

describe("what the change list says of them", () => {
  const changes = (a: SnapThread, b: SnapThread) => {
    const c = changesOf({ threads: [new Differ().threadDiff(a, b)] });
    return [c.messages, c.snippet];
  };

  it("a split is the new reply, split off the old; a merge the removed reply, merged into the other; neither adds words", () => {
    const first = "The first reply, which says rather more than the short note that follows it does.";
    expect([
      changes(thread(`${OP}\n\n${NOTE}`, "Next reply."), thread(OP, NOTE, "Next reply.")),
      changes(thread(first, NOTE), thread(`${first}\n\n${NOTE}`)),
    ]).toEqual([
      [[{ slug: "t", index: 1, op: "split", other: 0 }], null],
      [[{ slug: "t", index: 1, op: "merged", other: 0 }], null],
    ]);
  });

  it("a split that also edits, or a move between two replies that stay, lists each message changed", () => {
    const edited = "I sent you an invite, so the bus factor is now above one. Ask me for one too.";
    expect([
      changes(thread(`${OP}\n\n${NOTE}`, "Next reply."), thread(OP, edited, "Next reply.")).map((x) => (Array.isArray(x) ? x : x?.op)),
      changes(thread(`${OP}\n\n${NOTE}`, NEXT), thread(OP, `${NEXT}\n\n${NOTE}`))[0],
    ]).toEqual([
      [[{ slug: "t", index: 0, op: "edit" }, { slug: "t", index: 1, op: "ins" }], "ins"],
      [
        { slug: "t", index: 0, op: "edit" },
        { slug: "t", index: 1, op: "edit" },
      ],
    ]);
  });
});
