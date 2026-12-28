/**
 * The engine's behavior, case by case: ported from the Python suite (`tests/test_versions.py` on `py`) when the diff
 * became TS-only. `engine.test.ts` holds the outputs for whole sessions; these say what each rule does.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blockKey, parseBlocks } from "../../src/versions/blocks.js";
import { align, Differ, type Message, type SnapThread } from "../../src/versions/diff.js";
import type { El } from "../../src/versions/inline.js";
import { commitKind, EMPTY_TREE, memorySource, messagesJson, renderText, revisionsJson, revLabel, Session, WORKTREE, type Changes, type RawHistory } from "../../src/versions/index.js";
import { DOC_V2, draftCommits, draftSession, history, remoteSha, shaOf, T0 } from "./history.js";

/** `build_demo`'s session (`tests/fixtures/versions-engine/demo.json`): init (legacy doc) → migrate → edits → reorder
 * → promote → rename, with staging and upstream refs. `shas` in commit order. */
const demo = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "versions-engine", "demo.json"), "utf8")) as { raw: RawHistory };
const session = new Session(memorySource(demo.raw));
const shas = demo.raw.revisions.map((r) => r.sha).reverse();
const differ = new Differ();

type Seg = Record<string, unknown>;
const text = (op: string, t: string): Seg => ({ op, type: "text", text: t });

describe("revisions", () => {
  it("kinds come from the `thrds: <verb>` prefix", () => {
    expect(["thrds: push staging", "thrds: forward-port state", "v2: tweaks"].map(commitKind)).toEqual(["push", "thrds", "edit"]);
  });

  it("the timeline: newest first, with kinds, refs and summaries", () => {
    expect(session.timeline().map((r) => [r.sha, r.kind, r.refs, r.summary])).toEqual([
      [shas[5], "edit", ["HEAD"], "alpha → alpha2"],
      [shas[4], "promote", [], "alpha: state draft → posted, target – → #general"],
      [shas[3], "reorder", [], "beta: moved 02 → 01 · alpha: moved 01 → 02"],
      [shas[2], "edit", ["upstream", "staging"], "alpha: 2 messages edited · beta: +1 message"],
      [shas[1], "migrate", [], "split into per-thread files"],
      [shas[0], "init", [], "3 threads: preamble, alpha, beta"],
    ]);
  });
});

describe("the working tree", () => {
  // `slck versions` puts it first when session files differ from `HEAD`'s: here, alpha2's link edited.
  const head = shas[5]!;
  const wt = new Session(
    memorySource({
      revisions: [{ sha: WORKTREE, parent: head, time: 0, author: "Test", message: "uncommitted changes", refs: [], stamp: "s1" }, ...demo.raw.revisions],
      trees: { ...demo.raw.trees, [WORKTREE]: { ...demo.raw.trees[head]!, "02-alpha2.md": "wt-alpha2" } },
      blobs: { ...demo.raw.blobs, "wt-alpha2": "Alpha OP with a [link](https://a.example/three).\n\n+++\n\nAlpha reply one, revised.\n" },
    }),
  );

  it("resolves as itself, and `HEAD` stays the newest commit", () => {
    expect([wt.resolve(WORKTREE), wt.resolve("HEAD"), wt.resolve("HEAD~1")]).toEqual([WORKTREE, head, shas[4]]);
    expect(() => session.resolve(WORKTREE)).toThrow("not a revision: WORKTREE");
  });

  it("tops the timeline, diffed against `HEAD`", () => {
    expect(wt.timeline().slice(0, 2).map((r) => [r.sha, r.kind, r.refs, r.summary, r.stamp])).toEqual([
      [WORKTREE, "edit", [], "alpha2: 1 message edited", "s1"],
      [head, "edit", ["HEAD"], "alpha → alpha2", undefined],
    ]);
  });

  it("is the newest version in a message's history", () => {
    expect(wt.history(WORKTREE, "alpha2", 0).map((v) => [v.sha, v.slug, v.message])).toEqual([
      [shas[0], "alpha", "thrds: init demo"],
      [shas[2], "alpha", "v2: edit alpha, reply in beta"],
      [WORKTREE, "alpha2", "uncommitted changes"],
    ]);
  });

  it("names the users mentions show from its `thrds.yml`, the newest, for every revision", () => {
    const named = new Session(
      memorySource({
        revisions: wt.revisions(),
        trees: { ...demo.raw.trees, [WORKTREE]: { ...demo.raw.trees[head]!, "thrds.yml": "wt-state" } },
        blobs: { ...demo.raw.blobs, "wt-state": `${demo.raw.blobs[demo.raw.trees[head]!["thrds.yml"]!]}user_names:\n  U0ALEX: Alex Doe\n  U0BAD: 7\n` },
      }),
    );
    expect([named.userNames(), revisionsJson(named).users, session.userNames()]).toEqual([{ U0ALEX: "Alex Doe" }, { U0ALEX: "Alex Doe" }, {}]);
  });

  it("reads as `uncommitted`; a commit as its short sha", () => {
    expect([revLabel(WORKTREE), revLabel(head)]).toEqual(["uncommitted", head.slice(0, 7)]);
  });
});

describe("snapshots", () => {
  it("a legacy doc splits as `migrate` splits it", () => {
    const snap = session.snapshot(shas[0]!);
    expect([snap.layout, snap.threads.map((t) => [t.slug, t.index, t.file, t.state, t.messages.map((m) => m.md)])]).toEqual([
      "doc",
      [
        ["preamble", 0, "demo.md", "draft", ["Intro line."]],
        ["alpha", 1, "demo.md", "draft", ["Alpha OP with a [link](https://a.example/one).", "Alpha reply one."]],
        ["beta", 2, "demo.md", "draft", ["Beta OP."]],
      ],
    ]);
  });

  it("`migrate` is a layout change only", () => {
    const d = session.diff(null, shas[1]!);
    expect([d.layout, d.threads.map((t) => [t.slug, t.op])]).toEqual([
      ["doc", "threads"],
      [
        ["preamble", "same"],
        ["alpha", "same"],
        ["beta", "same"],
      ],
    ]);
  });

  it("posted messages carry their ids", () => {
    const alpha = session.snapshot(shas[4]!).threads[2]!;
    expect([alpha.slug, alpha.state, alpha.target, alpha.messages.map((m) => m.ids)]).toEqual(["alpha", "posted", "#general", [["prod:1.1"], ["prod:1.2"]]]);
  });

  it("a root commit diffs against the empty tree, which a request can name (a first push's base)", () => {
    const empty = session.resolve(EMPTY_TREE);
    expect([session.parent(shas[0]!), empty, session.diff(empty, shas[1]!).summary, (messagesJson(session, empty, {}) as { threads: unknown[] }).threads]).toEqual([
      EMPTY_TREE,
      EMPTY_TREE,
      "3 threads: preamble, alpha, beta",
      [],
    ]);
  });
});

describe("diffs", () => {
  const v2 = session.diff(null, shas[2]!);
  const alpha = v2.threads[1] as { messages: { blocks: { segs: Seg[] }[] }[] };

  it("a link whose URL changed is a change, though its text didn't", () => {
    expect(alpha.messages[0]!.blocks.map((b) => b.segs)).toEqual([
      [
        text("eq", "Alpha OP with a "),
        { op: "del", type: "link", url: "https://a.example/one", text: "link" },
        { op: "ins", type: "link", url: "https://a.example/two", text: "link" },
        text("eq", "."),
      ],
    ]);
  });

  it("an inserted phrase", () => {
    expect(alpha.messages[1]!.blocks[0]!.segs).toEqual([text("eq", "Alpha reply one"), text("ins", ", revised"), text("eq", ".")]);
  });

  it("a clause added at a line's end or cut from it: the line's last word kept, only the clause and its space marked", () => {
    const message = (md: string): Message => ({ md, blocks: parseBlocks(md), sender: null, icon: null, ids: [] });
    const segs = (a: string, b: string) => (differ.messageDiff(message(a), message(b)) as { blocks: { segs: Seg[] }[] }).blocks.map((x) => x.segs);
    expect([segs("Totals for the year", "Totals for the year so far"), segs("The team agreed on the budget for the venue last month", "The team agreed on the budget for the venue")]).toEqual([
      [[text("eq", "Totals for the year"), text("ins", " so far")]],
      [[text("eq", "The team agreed on the budget for the venue"), text("del", " last month")]],
    ]);
  });

  it("renders as text with git's word-diff marks", () => {
    const [a, b] = [shas[1]!, shas[2]!];
    expect(renderText(session.diff(a, b)).split("\n")).toEqual([
      `${a.slice(0, 7)}..${b.slice(0, 7)}  alpha: 2 messages edited · beta: +1 message`,
      "",
      "== alpha (01-alpha.md): edited",
      "-- message 1: edited",
      "   Alpha OP with a [-[link](https://a.example/one)-]{+[link](https://a.example/two)+}.",
      "-- message 2: edited",
      "   Alpha reply one{+, revised+}.",
      "",
      "== beta (02-beta.md): edited",
      "-- message 2: added",
      "   {+Beta reply.+}",
      "",
    ]);
  });

  it("a renamed thread file is a rename event", () => {
    expect(session.diff(null, shas[5]!).threads.map((t) => [t.slug, t.op, t.events])).toEqual([
      ["preamble", "same", []],
      ["beta", "same", []],
      ["alpha2", "same", [{ type: "rename", from: "alpha", to: "alpha2" }]],
    ]);
  });

  it("a message's history follows renames", () => {
    const versions = session.history(shas[5]!, "alpha2", 1) as { sha: string; slug: string; index: number; diff: { op: string } }[];
    expect(versions.map((v) => [v.sha, v.slug, v.index, v.diff.op])).toEqual([
      [shas[0], "alpha", 1, "ins"],
      [shas[2], "alpha", 1, "edit"],
    ]);
  });

  it("a message that isn't there has no history", () => {
    const at = shas[5]!.slice(0, 7);
    expect(() => session.history(shas[5]!, "nope", 0)).toThrow(new RangeError(`no message nope [0] at ${at}`));
    expect(() => session.history(shas[5]!, "alpha2", 99)).toThrow(new RangeError(`no message alpha2 [99] at ${at}`));
  });
});

describe("blocks", () => {
  it("parses each kind Slack shows", () => {
    const md = [
      "# Title",
      "",
      "Para line one",
      "line two with **bold**.",
      "",
      "- item one",
      "  continued",
      "1. numbered",
      "",
      "> quoted",
      "> more",
      "",
      "```py",
      "x = 1",
      "```",
      "",
      "---",
      "",
      "| a | b |",
      "|---|--:|",
      "| 1 | 2 |",
      "",
      "![chart](https://img.example/c.png)",
    ].join("\n");
    const t = (s: string, style?: El["style"]): El => ({ type: "text", text: s, ...(style ? { style } : {}) });
    expect(parseBlocks(md).map((b) => [b.kind, b.prefix, b.els, b.lang, b.lines, b.rows, b.aligns, b.url, b.alt])).toEqual([
      ["heading", "# ", [t("Title")], "", [], [], [], "", ""],
      ["para", "", [t("Para line one\nline two with "), t("bold", { bold: true }), t(".")], "", [], [], [], "", ""],
      ["item", "- ", [t("item one\ncontinued")], "", [], [], [], "", ""],
      ["item", "1. ", [t("numbered")], "", [], [], [], "", ""],
      ["quote", "", [t("quoted\nmore")], "", [], [], [], "", ""],
      ["code", "", [], "py", ["x = 1"], [], [], "", ""],
      ["rule", "", [], "", [], [], [], "", ""],
      ["table", "", [], "", [], [["a", "b"], ["1", "2"]], [null, "right"], "", ""],
      ["image", "", [], "", [], [], [], "https://img.example/c.png", "chart"],
    ]);
  });

  it("items carry their nesting level; a level change is an edit, the marker's indentation alone isn't", () => {
    expect(parseBlocks("- a\n  - b\n      - c\n  - b2\n- d\n\nPara\n\n    - e").map((b) => [b.kind, b.level])).toEqual([
      ["item", 0],
      ["item", 1],
      ["item", 2],
      ["item", 1],
      ["item", 0],
      ["para", 0],
      ["item", 0],
    ]);
    const [flat] = parseBlocks("- x");
    const [, nested] = parseBlocks("- a\n    - x");
    const [spaced] = parseBlocks("    - x");
    expect([blockKey(flat!) === blockKey(nested!), blockKey(flat!) === blockKey(spaced!), blockKey(flat!, true) === blockKey(spaced!, true)]).toEqual([false, true, false]);
    const prefix = (op: string): Seg => ({ ...text(op, "    - "), prefix: true });
    expect([differ.blockDiff(flat!, nested!), differ.blockDiff(null, nested!)]).toEqual([
      { op: "edit", kind: "item", level: [0, 1], segs: [prefix("eq"), text("eq", "x")] },
      { op: "ins", kind: "item", level: 1, segs: [prefix("ins"), text("ins", "x")] },
    ]);
  });

  it("emoji carry their character", () => {
    expect(parseBlocks("Ship it :tada:")[0]!.els).toEqual([
      { type: "text", text: "Ship it " },
      { type: "emoji", name: "tada", unicode: "🎉" },
    ]);
  });

  it("tables diff by row and cell, ignoring padding", () => {
    const [a] = parseBlocks("| name | n |\n|---|---|\n| x | 1 |\n| y | 2 |");
    const [b] = parseBlocks("|   name   | n |\n|---|---|\n| x | 1 |\n| y | 3 |\n| z | 4 |");
    const t = differ.blockDiff(a!, b!).table as { cols: string[]; rows: { op: string; header: boolean; cells: { op: string; segs: Seg[] }[] }[] };
    expect([t.cols, t.rows.map((r) => [r.op, r.header, r.cells.map((c) => [c.op, c.segs])])]).toEqual([
      ["same", "same"],
      [
        ["same", true, [["same", [text("eq", "name")]], ["same", [text("eq", "n")]]]],
        ["same", false, [["same", [text("eq", "x")]], ["same", [text("eq", "1")]]]],
        ["edit", false, [["same", [text("eq", "y")]], ["edit", [text("del", "2"), text("ins", "3")]]]],
        ["ins", false, [["ins", [text("ins", "z")]], ["ins", [text("ins", "4")]]]],
      ],
    ]);
  });

  it("a whitespace-only change shows only with `ws`", () => {
    const [a] = parseBlocks("one  two");
    const [b] = parseBlocks("one two");
    expect([differ.blockDiff(a!, b!).op, differ.blockDiff(a!, b!, true).op]).toEqual(["same", "edit"]);
  });
});

describe("alignment", () => {
  const message = (md: string, rest: Partial<Message> = {}): Message => ({ md, blocks: parseBlocks(md), sender: null, icon: null, ids: [], ...rest });
  const thread = (texts: string[], ids?: string[][]): SnapThread => ({
    slug: "t",
    index: 1,
    file: "01-t.md",
    messages: texts.map((t, k) => message(t, { ids: ids?.[k] ?? [] })),
    state: null,
    target: null,
    error: null,
  });
  type M = { op: string; a: number | null; b: number | null; moved: boolean };
  const ops = (a: string[], b: string[], ids?: [string[][], string[][]]) =>
    (differ.threadDiff(thread(a, ids?.[0]), thread(b, ids?.[1])).messages as M[]).map((m) => [m.op, m.a, m.b, m.moved]);

  it("a similar message is an edit; a rewrite is removed plus added", () => {
    expect(
      ops(
        ["The quick brown fox jumps over the lazy dog.", "Second message."],
        ["The quick brown fox leaps over the lazy dog.", "Totally different words here now."],
      ),
    ).toEqual([
      ["edit", 0, 0, false],
      ["del", 1, null, false],
      ["ins", null, 1, false],
    ]);
  });

  it("a lengthened message is an edit (containment); a same-topic rewrite is removed plus added", () => {
    // Kept its opening, reworded a little and grew a lot (24 → 82 words, 20 kept): the ratio is 0.38, but 0.83 of the
    // shorter side survives.
    const lengthened = [
      "The garden committee met on Tuesday to review the spring plan. We agreed to order seeds next week and ask the volunteers for help.",
      "The garden committee met on Tuesday to review the spring plan. We decided to order seeds this week, and to ask the volunteers for help with planting. The order covers tomatoes, peppers, beans and squash, plus compost for the two new raised beds near the fence. Planting starts on the first Saturday in April, weather permitting, and should take most of the morning. Anyone who wants a plot this year should sign up at the library desk by the end of March.",
    ];
    // Rewritten from scratch on the same topic (39 → 75 words, 4 kept).
    const rewritten = [
      "Quick update on the garden: the committee still needs to settle the spring plan, and nobody has ordered seeds yet. If you can help on a weekend in April, please tell me soon so we can plan around it.",
      "Planting day is set for the first Saturday in April. Bring gloves, a trowel and water; we will supply seedlings, compost and tools for anyone who needs them. The committee picked tomatoes, peppers, beans and squash this year, and the two new raised beds by the fence are reserved for the school group. Plots are first come, first served, so sign up at the library desk before the end of March if you want one.",
    ];
    expect([ops([lengthened[0]!], [lengthened[1]!]), ops([rewritten[0]!], [rewritten[1]!])]).toEqual([
      [["edit", 0, 0, false]],
      [
        ["del", 0, null, false],
        ["ins", null, 0, false],
      ],
    ]);
  });

  const words = (n: number, start = 0) => Array.from({ length: n }, (_, k) => `w${start + k}`).join(" ");
  it.each([
    ["ratio 0.5 clears the bar (4 words is under the containment floor)", words(4), `${words(4)} ${words(8, 100)}`, 0.5],
    ["all 5 of the shorter side's words survive: ratio 0.22, containment 1.0", words(5), words(40), 0.22],
    ["all 4 survive, but 4 words is under the containment floor", words(4), words(40), null],
    ["7 of 10 survive: containment 0.7 clears the bar", words(10), `${words(7)} ${words(33, 100)}`, 0.28],
    ["6 of 10: neither containment 0.6 nor ratio 0.24 does", words(10), `${words(6)} ${words(34, 100)}`, null],
    ["nothing shared", words(5), words(5, 100), null],
    ["both empty is equal", "", "", 1.0],
  ] as const)("similarity: %s", (_, a, b, score) => {
    const s = differ.similarity(a, b);
    expect(s === null ? null : Math.round(s * 100) / 100).toBe(score);
  });

  it("a reordered message is a move", () => {
    expect(ops(["One.", "Two.", "Three."], ["Two.", "One.", "Three."])).toEqual([
      ["same", 1, 0, true],
      ["same", 0, 1, false],
      ["same", 2, 2, false],
    ]);
  });

  it("posted ids pair a reorder plus a rewrite", () => {
    expect(
      ops(["Hello world.", "Second."], ["Something else entirely, rewritten from scratch.", "Hello world."], [
        [["prod:1"], ["prod:2"]],
        [["prod:2"], ["prod:1"]],
      ]),
    ).toEqual([
      ["edit", 1, 0, true],
      ["same", 0, 1, false],
    ]);
  });

  it("removed items go after their predecessor", () => {
    expect(align(["a", "b", "c"], ["a", "c"], () => null)).toEqual([
      { a: 0, b: 0, moved: false },
      { a: 1, b: null, moved: false },
      { a: 2, b: 1, moved: false },
    ]);
  });

  it("a sender change is an edit", () => {
    const d = differ.messageDiff(message("Hi.", { sender: "bot" }), message("Hi.", { sender: "@alice" }));
    expect([d.op, d.sender]).toEqual(["edit", ["bot", "@alice"]]);
  });

  it("items rewritten past pairing as an edit still pair for word highlights, in order", () => {
    // A removed item with no counterpart (the sub-point) gets no `words`, nor does an unrelated item.
    const a = [
      "- Keep this item",
      "- **Rate** nets out similarly for him as the rate we agreed on.",
      "    - It adds up to more overhead for us over the contract.",
      "- Unrelated old point",
    ].join("\n");
    const b = [
      "- Keep this item",
      "- **Rate** splits the difference: it costs us more than the rate we agreed on, and nets him less after taxes.",
      "- Something new entirely",
    ].join("\n");
    const marked = (segs: Seg[]) => segs.map((s) => (s.op === "eq" ? s.text : s.op === "del" ? `[-${s.text}-]` : `{+${s.text}+}`)).join("");
    const d = differ.messageDiff(message(a), message(b)) as { blocks: { op: string; words?: Seg[] }[] };
    const rate = "- Rate [-nets out similarly for him as -]{+splits the difference: it costs us more than +}the rate we agreed on{+, and nets him less after taxes+}.";
    expect(d.blocks.map((blk) => [blk.op, blk.words ? marked(blk.words) : null])).toEqual([
      ["same", null],
      ["del", rate],
      ["del", null],
      ["del", null],
      ["ins", rate],
      ["ins", null],
    ]);
  });
});

describe("a revision's changes (the rail's titles)", () => {
  const none: Changes = { messages: [], added: [], removed: [], renamed: [], reordered: [], snippet: null, bookkeeping: false };
  const msg = (index: number, op: string) => ({ slug: "digest", index, op });
  const ins = (before: string, text: string, after: string) => ({ op: "ins", before, text, after });
  const created = { ...none, added: [{ slug: "digest", messages: 3 }], snippet: ins("", "Weekly usage: 1,234 GPU-hours across 56 jobs.", "") };
  const tightened = ins("Weekly usage: 1,", "345", " GPU-hours across 57…");

  it("lists each message changed, a rewrite as one; a push's are what it sent, since the last sync with its target", () => {
    const timeline = new Session(memorySource(draftSession())).timeline();
    expect(timeline.reverse().map((r) => [r.message, r.since ?? null, r.changes])).toEqual([
      ["thrds: init digest", null, { ...none, bookkeeping: true }],
      ["draft the weekly digest", null, created],
      ["thrds.yml: digest is a draft", null, { ...none, bookkeeping: true }],
      // The first push sent everything.
      ["thrds: push staging", EMPTY_TREE, created],
      ["tighten the numbers, add sweeps", null, { ...none, messages: [msg(0, "edit"), msg(1, "rewrite"), msg(3, "ins")], snippet: tightened }],
      // Against the first push, whose ids pair reply [1] as an edit.
      ["thrds: push staging", shaOf(3), { ...none, messages: [msg(0, "edit"), msg(1, "edit"), msg(3, "ins")], snippet: tightened }],
      ["thrds: pull staging", null, { ...none, messages: [msg(2, "edit"), msg(4, "ins")], snippet: ins("", "Eval: 334 GPU-h, all on the shared pool this week.", "") }],
      // A doubled space: no change unless whitespace counts.
      ["uncommitted changes", null, { ...none, bookkeeping: true, wsOnly: true }],
    ]);
  });

  it("says a mention as the name thrds knows, prefers added words to removed ones, and reads a trailing space alone as whitespace", () => {
    const yml = JSON.stringify({ session_id: "sid", platform: "slack", user_names: { U0ALEX: "alex" }, threads: {} }, null, 1) + "\n";
    const doc = (...ms: string[]) => ({ "01-ask.md": ms.join("\n\n+++\n\n") + "\n" });
    const raw = history(
      [
        { message: "thrds: init ask", files: { "thrds.yml": yml } },
        { message: "draft", files: doc("Hi.", "<@U0ALEX> please review the draft.") },
        { message: "move the mention to a new reply", files: doc("Hi.", "please review the draft.", "<@U0ALEX> I sent you an invite.") },
        { message: "drop the mention", files: doc("Hi.", "please review the draft.", "I sent you an invite.") },
      ],
      doc("Hi. ", "please review the draft.", "I sent you an invite."),
    );
    const timeline = new Session(memorySource(raw)).timeline().reverse();
    const ask = (index: number, op: string) => ({ slug: "ask", index, op });
    expect(timeline.slice(2).map((r) => [r.message, r.changes])).toEqual([
      ["move the mention to a new reply", { ...none, messages: [ask(1, "edit"), ask(2, "ins")], snippet: ins("", "@alex I sent you an invite.", "") }],
      ["drop the mention", { ...none, messages: [ask(2, "edit")], snippet: { op: "del", before: "", text: "@alex", after: " I sent you an…" } }],
      ["uncommitted changes", { ...none, bookkeeping: true, wsOnly: true }],
    ]);
  });

  it("names the thread a target replies into, so a retarget within one channel reads in the log", () => {
    const yml = (threadTs: string) =>
      JSON.stringify({ session_id: "sid", platform: "slack", channel_names: { C0GEN: "general" }, threads: { ask: { state: "draft", remotes: { prod: { channel: "C0GEN", thread_ts: threadTs } } } } }, null, 1) + "\n";
    const raw = history([
      { message: "thrds: init ask", files: { "thrds.yml": yml("1.000100"), "01-ask.md": "Hi.\n" } },
      { message: "thrds: retarget ask", files: { "thrds.yml": yml("2.000100") } },
    ]);
    const s = new Session(memorySource(raw));
    const [b, a] = raw.revisions.map((r) => r.sha);
    expect(s.diff(a!, b!).summary).toEqual("ask: target #general (reply to 1.000100) → #general (reply to 2.000100)");
  });

  it("renames and reorders are changes; state, target and layout alone are bookkeeping", () => {
    expect(session.timeline().reverse().map((r) => [r.message, r.changes.bookkeeping, r.changes.renamed, r.changes.reordered])).toEqual([
      ["thrds: init demo", false, [], []],
      ["thrds: migrate demo.md → per-thread files", true, [], []],
      ["v2: edit alpha, reply in beta", false, [], []],
      ["thrds: reorder", false, [], ["beta", "alpha"]],
      ["thrds: promote alpha", true, [], []],
      ["rename alpha", false, [{ from: "alpha", to: "alpha2" }], []],
    ]);
  });
});

describe("sync state (the rail's head)", () => {
  const none: Changes = { messages: [], added: [], removed: [], renamed: [], reordered: [], snippet: null, bookkeeping: false };
  const sync = (raw: RawHistory) => new Session(memorySource(raw)).sync();

  it("staging matches when the newest version's drafts are what it last showed; the gist is a commit behind", () => {
    expect(sync(history(draftCommits, undefined, { staging: 6, "g/main": 5 }))).toEqual({
      gist: { ref: "g/main", behind: 1 },
      remotes: [{ name: "staging", sha: shaOf(6), time: T0 + 6 * 3600, changes: { ...none, bookkeeping: true } }],
    });
  });

  it("staging differs by what a push would send, against a snapshot outside the history; a gist off HEAD's line is behind by an unknown count", () => {
    // As of the second push: staging shows what it sent, and the working tree edits a reply since.
    const commits = draftCommits.slice(0, 6).map((c) => ({ ...c, refs: [] }));
    const worktree = { "01-digest.md": DOC_V2.replace("Training ran 950 GPU-h", "Training ran 960 GPU-h") };
    expect(sync(history(commits, worktree, { staging: { "01-digest.md": DOC_V2 }, "g/main": { "01-digest.md": DOC_V2 } }))).toEqual({
      gist: { ref: "g/main", behind: null },
      remotes: [
        {
          name: "staging",
          sha: remoteSha("staging"),
          time: T0 + 5 * 3600,
          changes: { ...none, messages: [{ slug: "digest", index: 1, op: "edit" }], snippet: { op: "ins", before: "Training ran ", text: "960", after: " GPU-h, most of it on…" } },
        },
      ],
    });
  });

  it("a snapshot that differs only in spacing (a trailing space the parser drops) still matches, spacing aside", () => {
    const commits = draftCommits.slice(0, 6).map((c) => ({ ...c, refs: [] }));
    expect(sync(history(commits, undefined, { staging: { "01-digest.md": DOC_V2.replace("57 jobs.", "57 jobs. ") } })).remotes.map((r) => r.changes)).toEqual([
      { ...none, bookkeeping: true, wsOnly: true },
    ]);
  });

  it("each remote compares only the threads it holds: staging the drafts, prod the posted", () => {
    const yml = JSON.stringify({ session_id: "sid", platform: "slack", threads: { news: { state: "posted" }, plan: { state: "draft" } } }, null, 1) + "\n";
    const raw = history(
      [{ message: "thrds: init", files: { "thrds.yml": yml, "01-news.md": "We shipped the new queue.\n", "02-plan.md": "Next: the eval pool.\n" } }],
      undefined,
      // Staging still has the posted thread's frozen copy (not compared), and not the new draft; prod has the posted
      // thread as it was posted.
      { staging: { "01-news.md": "We shipped a queue.\n" }, prod: { "01-news.md": "We shipped the queue.\n" } },
    );
    expect(sync(raw).remotes.map((r) => [r.name, r.changes])).toEqual([
      ["staging", { ...none, added: [{ slug: "plan", messages: 1 }], snippet: { op: "ins", before: "", text: "Next: the eval pool.", after: "" } }],
      ["prod", { ...none, messages: [{ slug: "news", index: 0, op: "edit" }], snippet: { op: "ins", before: "We shipped the ", text: "new", after: " queue." } }],
    ]);
  });
});

