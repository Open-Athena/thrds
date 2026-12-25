import { describe, expect, it } from "vitest";
import { applyEdit, EditError, editOps, messageBodies, type EditOp } from "../../src/versions/edit";
import { parseThread } from "../../src/versions/md";

/** A three-message thread whose spacing isn't canonical (two blank lines before `[2]`'s `+++`), to show edits keep it. */
const THREAD = "First line.\n\n+++\n\nSecond, a paragraph.\n\nAnd its second paragraph.\n\n\n+++\n\nThird.\n";

const edit = (text: string, e: EditOp): string => applyEdit(text, e);

describe("applyEdit", () => {
  it("sets one message's body, leaving the others and their spacing as written", () => {
    expect(edit(THREAD, { op: "set", index: 1, body: "  Second, rewritten.\n" })).toBe(
      "First line.\n\n+++\n\nSecond, rewritten.\n\n\n+++\n\nThird.\n",
    );
  });

  it("splits a message at the cursor: the rest becomes the next message, and the later ones shift down", () => {
    const body = "Second, a paragraph.\n\nAnd its second paragraph.";
    expect(edit(THREAD, { op: "split", index: 1, body, at: body.indexOf("And") })).toBe(
      "First line.\n\n+++\n\nSecond, a paragraph.\n\n+++\n\nAnd its second paragraph.\n\n\n+++\n\nThird.\n",
    );
  });

  it("splits the last message, keeping the file's final newline", () => {
    expect(edit("One.\n\n+++\n\nTwo. Three.\n", { op: "split", index: 1, body: "Two. Three.", at: 4 })).toBe("One.\n\n+++\n\nTwo.\n\n+++\n\nThree.\n");
  });

  it("splits the OP: its second half is a reply from the OP's sender", () => {
    const text = "---\nop_sender: bot\nsender.bot.name: Bot\n---\n\nHello. World.\n";
    expect(edit(text, { op: "split", index: 0, body: "Hello. World.", at: 6 })).toBe(
      "---\nop_sender: bot\nsender.bot.name: Bot\n---\n\nHello.\n\n+++ as bot\n\nWorld.\n",
    );
  });

  it("keeps a split message's reactions on its first half, which keeps its Slack message", () => {
    const body = "Poll: pick one.\nOptions follow.\n\n<!-- reactions: one two -->";
    expect(edit(`${body}\n`, { op: "split", index: 0, body, at: body.indexOf("Options") })).toBe(
      "Poll: pick one.\n\n<!-- reactions: one two -->\n\n+++\n\nOptions follow.\n",
    );
  });

  it("joins a message with the next, keeping the first's reactions and dropping the second's", () => {
    const text = "One.\n\n<!-- reactions: eyes -->\n\n+++\n\nTwo.\n<!-- reactions: tada -->\n\n+++\n\nThree.\n";
    expect(edit(text, { op: "join", index: 0 })).toBe("One.\n\nTwo.\n\n<!-- reactions: eyes -->\n\n+++\n\nThree.\n");
  });

  it("joins the last two messages, keeping the final newline", () => {
    expect(edit(THREAD, { op: "join", index: 1 })).toBe("First line.\n\n+++\n\nSecond, a paragraph.\n\nAnd its second paragraph.\n\nThird.\n");
  });

  it("adds a reply after a message, from the default sender", () => {
    expect(edit(THREAD, { op: "insert", index: 0, body: "New." })).toBe(
      "First line.\n\n+++\n\nNew.\n\n+++\n\nSecond, a paragraph.\n\nAnd its second paragraph.\n\n\n+++\n\nThird.\n",
    );
    expect(edit(THREAD, { op: "insert", index: 2, body: "Last." })).toBe(
      "First line.\n\n+++\n\nSecond, a paragraph.\n\nAnd its second paragraph.\n\n\n+++\n\nThird.\n\n+++\n\nLast.\n",
    );
  });

  it("deletes a reply", () => {
    expect(edit(THREAD, { op: "delete", index: 1 })).toBe("First line.\n\n+++\n\nThird.\n");
    expect(edit(THREAD, { op: "delete", index: 2 })).toBe("First line.\n\n+++\n\nSecond, a paragraph.\n\nAnd its second paragraph.\n");
  });

  it("deletes the OP, making the first reply the OP", () => {
    expect(edit(THREAD, { op: "delete", index: 0 })).toBe("Second, a paragraph.\n\nAnd its second paragraph.\n\n\n+++\n\nThird.\n");
  });

  it("moves a message, its sender with it", () => {
    const text = "---\nsender.gcs.name: GCS\n---\n\nOP.\n\n+++\n\nMine.\n\n+++ as gcs\n\nFrom gcs.\n";
    expect(edit(text, { op: "move", index: 2, by: -1 })).toBe("---\nsender.gcs.name: GCS\n---\n\nOP.\n\n+++ as gcs\n\nFrom gcs.\n\n+++\n\nMine.\n");
    expect(edit(text, { op: "move", index: 1, by: 1 })).toBe(edit(text, { op: "move", index: 2, by: -1 }));
  });

  it("moves a reply into the OP's place when it's from the OP's sender", () => {
    expect(edit(THREAD, { op: "move", index: 1, by: -1 })).toBe(
      "Second, a paragraph.\n\nAnd its second paragraph.\n\n+++\n\nFirst line.\n\n\n+++\n\nThird.\n",
    );
  });

  it("writes text that parses to the messages the edit describes", () => {
    const body = "Second, a paragraph.\n\nAnd its second paragraph.";
    const out = edit(THREAD, { op: "split", index: 1, body, at: body.indexOf("And") });
    expect(parseThread(out).thread.messages.map((m) => m.content)).toEqual(["First line.", "Second, a paragraph.", "And its second paragraph.", "Third."]);
  });

  it("refuses what the file can't hold", () => {
    const refused = (text: string, e: EditOp): string => {
      try {
        applyEdit(text, e);
      } catch (err) {
        if (err instanceof EditError) return err.message;
        throw err;
      }
      return "allowed";
    };
    const theirs = "OP.\n\n+++ @alice\n\nAlice's reply.\n\n+++\n\nMine.\n";
    const asOther = "---\nsender.gcs.name: GCS\n---\n\nOP.\n\n+++ as gcs\n\nFrom gcs.\n";
    expect([
      refused(THREAD, { op: "set", index: 1, body: " \n" }),
      refused(THREAD, { op: "split", index: 0, body: "First line.", at: 0 }),
      refused(THREAD, { op: "split", index: 0, body: "First line.", at: 11 }),
      refused(theirs, { op: "set", index: 1, body: "Rewritten." }),
      refused(theirs, { op: "join", index: 0 }),
      refused(theirs, { op: "move", index: 2, by: -1 }),
      refused(asOther, { op: "move", index: 1, by: -1 }),
      refused(asOther, { op: "delete", index: 0 }),
      refused("Only.\n", { op: "delete", index: 0 }),
      refused(THREAD, { op: "join", index: 2 }),
    ]).toEqual([
      "[1] would be empty",
      "the part before the cursor would be empty",
      "the part after the cursor would be empty",
      "[1] is alice's reply, not yours to change",
      "[1] is alice's reply, not yours to change",
      "[1] is alice's reply, not yours to change",
      "[1] can't be the OP: the OP is from your default sender",
      "deleting the OP makes [1] the OP, but it's from another sender",
      "a thread's only message can't be deleted",
      "no message [3]",
    ]);
  });
});

describe("editOps", () => {
  it("allows what applyEdit allows, per message", () => {
    const text = "---\nsender.gcs.name: GCS\n---\n\nOP.\n\n+++\n\nMine.\n\n+++ @alice\n\nAlice's.\n\n+++ as gcs\n\nFrom gcs.\n";
    expect(editOps(text)).toEqual([
      { edit: true, join: true, delete: true, up: false, down: true },
      { edit: true, join: false, delete: true, up: true, down: false },
      { edit: false, join: false, delete: false, up: false, down: false },
      { edit: true, join: false, delete: true, up: false, down: false },
    ]);
  });
});

describe("messageBodies", () => {
  it("reads each message's body as parseThread does", () => {
    expect(messageBodies(THREAD)).toEqual(parseThread(THREAD).thread.messages.map((m) => m.content));
  });
});
