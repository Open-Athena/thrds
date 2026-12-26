/**
 * Editing from the version viewer (`specs/done/viewer-editing.md`, Phase 2): the data layer's writes (`serverEdits`, and
 * the files an edit applies to, `editFiles`), what a message draws with the editing controls (its bar, or the editor),
 * and discarding the local edits. The edits themselves are `tests/versions/edit.test.ts`'s; clicking through them is
 * checked in a browser.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { editFiles, serverEdits, type EditFiles, type Edits, type Raw, type WriteOutcome } from "../src/version-view/data";
import { Discard, discardEdits, EditContext, Editable, type EditCtl, type Open } from "../src/version-view/edit";
import { editOps, WORKTREE } from "../src/versions/index";

const THREAD = "OP.\n\n+++\n\nMine.\n\n+++ @alice\n\nAlice's.\n";

/** A controller over `THREAD` in `01-beta.md`, with the editor open on `open` (if any). */
const ctl = (open: Open | null = null): EditCtl => ({
  ops: (file) => (file === "01-beta.md" ? editOps(THREAD) : null),
  drawn: () => ({ text: THREAD, base: "b1", committed: null }),
  open,
  start: () => {},
  close: () => {},
  run: async () => {},
  busy: false,
  notice: null,
  dismiss: () => {},
  generation: 0,
  discardable: [],
  discard: async () => {},
});

const drawIn = (c: EditCtl | null, index: number, file: string | undefined) =>
  renderToStaticMarkup(
    <EditContext.Provider value={c}>
      <Editable file={file} index={index} preview={(md) => <i>preview: {md}</i>}>
        <p>message {index}</p>
      </Editable>
    </EditContext.Provider>,
  );
const draw = (c: EditCtl | null, index: number) => drawIn(c, index, "01-beta.md");

/** The bar's buttons' labels; `null` without a bar. */
const bar = (h: string): string[] | null => {
  const m = /<span class="tve-bar">([\s\S]*?)<\/span>$/.exec(h.replace(/<\/div>$/, ""));
  return m === null ? null : [...m[1]!.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((b) => b[1]!);
};

describe("a message of the newest version", () => {
  it("has a bar with the edits its place allows: none on another's reply", () => {
    expect([0, 1, 2].map((i) => bar(draw(ctl(), i)))).toEqual([
      ["edit", "↓", "join ↓", "+ reply", "delete"],
      ["edit", "↑", "+ reply", "delete"],
      ["+ reply"],
    ]);
  });

  it("is drawn as it is, without a bar, where it can't be edited", () => {
    expect([draw(null, 0), drawIn(ctl(), 0, undefined), drawIn(ctl(), 0, "02-other.md")]).toEqual(["<p>message 0</p>", "<p>message 0</p>", "<p>message 0</p>"]);
  });

  it("names its file and index for `e`, and opens on a click only if it can be edited", () => {
    const attrs = (h: string) => /<div class="tve-msg"([^>]*)>/.exec(h)![1];
    expect([attrs(draw(ctl(), 1)), attrs(draw(ctl(), 2))]).toEqual([
      ' data-edit-file="01-beta.md" data-edit-index="1" data-can-edit="true"',
      ' data-edit-file="01-beta.md" data-edit-index="2"',
    ]);
  });

  it("is replaced by the editor while it's open: its Markdown, the actions, and the preview", () => {
    const h = draw(ctl({ file: "01-beta.md", index: 1, insert: false, base: "b1", body: "Mine." }), 1);
    expect([
      /<b>([^<]*)<\/b>/.exec(h)![1],
      /<textarea[^>]*>([^<]*)<\/textarea>/.exec(h)![1],
      [...h.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((b) => b[1]),
      /<div class="tve-preview">(.*?)<\/div>/.exec(h)![1],
      h.includes("message 1"),
    ]).toEqual(["Editing [1]", "Mine.", ["save", "split at cursor", "cancel"], "<i>preview: Mine.</i>", false]);
  });

  it("is followed by the editor for a new reply after it, empty, without a split", () => {
    const h = draw(ctl({ file: "01-beta.md", index: 0, insert: true, base: "b1", body: "OP." }), 0);
    expect([
      /<p>([^<]*)<\/p>/.exec(h)![1],
      /<b>([^<]*)<\/b>/.exec(h)![1],
      /<textarea[^>]*>([^<]*)<\/textarea>/.exec(h)![1],
      [...h.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((b) => b[1]).slice(-2),
      h.includes("tve-preview"),
    ]).toEqual(["message 0", "New reply after [0]", "", ["save", "cancel"], false]);
  });
});

describe("`editFiles`", () => {
  const raw = (worktree: boolean): Raw => ({
    session: "s",
    me: null,
    docHint: null,
    revisions: [
      ...(worktree ? [{ sha: WORKTREE, parent: "c1", time: 2, author: "", message: "uncommitted changes", refs: [], stamp: "st" }] : []),
      { sha: "c1", parent: null, time: 1, author: "", message: "init", refs: [] },
    ],
    trees: {
      [WORKTREE]: { "01-beta.md": "b2", "02-gamma.md": "g1", "03-delta.md": "d1", "thrds.yml": "y1" },
      c1: { "01-beta.md": "b1", "02-gamma.md": "g1" },
    },
    blobs: { b1: "Old.\n", b2: "New.\n", g1: "Same.\n", d1: "Added.\n", y1: "platform: slack\n" },
  });

  it("is the newest version's thread files: text, blob id, and the committed text of each edited since", () => {
    expect(editFiles(raw(true))).toEqual({
      sha: WORKTREE,
      stamp: "st",
      files: {
        "01-beta.md": { text: "New.\n", base: "b2", committed: "Old.\n" },
        "02-gamma.md": { text: "Same.\n", base: "g1", committed: null },
        "03-delta.md": { text: "Added.\n", base: "d1", committed: null },
      },
    });
  });

  it("has no committed text to go back to when the newest version is a commit", () => {
    expect(editFiles(raw(false))).toEqual({
      sha: "c1",
      stamp: undefined,
      files: {
        "01-beta.md": { text: "Old.\n", base: "b1", committed: null },
        "02-gamma.md": { text: "Same.\n", base: "g1", committed: null },
      },
    });
  });
});

describe("discarding the local edits", () => {
  const FILES: EditFiles = {
    sha: WORKTREE,
    stamp: "st",
    files: {
      "02-gamma.md": { text: "New g.\n", base: "g2", committed: "Old g.\n" },
      "01-beta.md": { text: "New b.\n", base: "b2", committed: "Old b.\n" },
      "03-delta.md": { text: "Added.\n", base: "d1", committed: null },
    },
  };
  /** `Edits` over `FILES`, answering each write from `answers` (by file; default saved), and recording them. */
  const edits = (answers: Record<string, WriteOutcome> = {}) => {
    const sent: [string, string, string][] = [];
    const e: Edits = {
      allowed: async () => true,
      write: async (file, base, content) => {
        sent.push([file, base, content]);
        return answers[file] ?? { kind: "saved", base: `${base}'` };
      },
      files: () => FILES,
    };
    return { e, sent };
  };

  it("writes each edited file's committed text back at the blob id the page read, in file order", async () => {
    const { e, sent } = edits();
    expect([await discardEdits(e), sent]).toEqual([
      null,
      [
        ["01-beta.md", "b2", "Old b.\n"],
        ["02-gamma.md", "g2", "Old g.\n"],
      ],
    ]);
  });

  it("keeps a file that changed on disk, or that the server refused, and says which", async () => {
    const { e, sent } = edits({
      "01-beta.md": { kind: "stale", error: "01-beta.md changed on disk since the page read it", content: "Newer b.\n" },
      "02-gamma.md": { kind: "failed", error: "writes from the page are off" },
    });
    expect([await discardEdits(e), sent.length]).toEqual([
      {
        file: "01-beta.md",
        text: "Not discarded: 01-beta.md changed on disk since the page read it (an editor, an agent, or a pull), so its edits were kept; 02-gamma.md: writes from the page are off.",
      },
      2,
    ]);
  });

  it("is offered in the rail only where there are edits to discard", () => {
    const rail = (discardable: string[]) =>
      renderToStaticMarkup(
        <EditContext.Provider value={{ ...ctl(), discardable }}>
          <Discard />
        </EditContext.Provider>,
      );
    expect([rail([]), rail(["01-beta.md"]).replace(/<span[^>]*>|<\/span>/g, "")]).toEqual([
      "",
      '<button type="button" class="tpv-link tve-discard">discard</button>',
    ]);
  });
});

describe("`serverEdits`", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const answer = (status: number, body: object) => {
    const sent: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      sent.push({ url, init });
      return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    });
    return sent;
  };

  it("PUTs the file's new content and the blob id it was read at, as JSON, and reads the new id", async () => {
    const sent = answer(200, { base: "b2" });
    const out = await serverEdits("http://viewer.test").write("01-beta.md", "b1", "New.\n");
    expect([out, sent.map(({ url, init }) => [url, init!.method, init!.headers, init!.body])]).toEqual([
      { kind: "saved", base: "b2" },
      [["http://viewer.test/api/thread/01-beta.md", "PUT", { "Content-Type": "application/json" }, '{"content":"New.\\n","base":"b1"}']],
    ]);
  });

  it("reads a 409 as stale, with what's on disk, and any other refusal as failed", async () => {
    answer(409, { error: "01-beta.md changed on disk since the page read it", content: "Other.\n", base: "b3" });
    const stale = await serverEdits().write("01-beta.md", "b1", "New.\n");
    answer(400, { error: "bad request: Thread 'beta': reply 1 is empty" });
    const failed = await serverEdits().write("01-beta.md", "b1", "New.\n");
    expect([stale, failed]).toEqual([
      { kind: "stale", error: "01-beta.md changed on disk since the page read it", content: "Other.\n" },
      { kind: "failed", error: "bad request: Thread 'beta': reply 1 is empty" },
    ]);
  });

  it("asks whether the page may write", async () => {
    const sent = answer(200, { edit: false });
    expect([await serverEdits().allowed(), sent.map((s) => s.url)]).toEqual([false, ["/api/edit"]]);
  });
});
