/**
 * The version viewer's rendering of a diff, against real engine output (`fixtures/versions-diff.json`, recorded from the
 * Python engine before the diff became TS-only; the engine's own fixtures and `tests/versions/` cover it since).
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlockDiffView, itemShows, MergeAt, MessageView, shows, type ImageSrc } from "../src/version-view/render";
import type { BlockDiff, ItemOp, Messages, Op, Revision, Seg, Side, SnapMessage, SnapshotDiff, SnapThread, ThreadDiff } from "../src/version-view/types";
import { localize, msgTime, nameOf, place, sideData, SlackPane, Views, type Blob } from "../src/version-view/views";
import { baseWords, changeList, isBookkeeping, kindInfo, Rail, refBadges, revTitle, syncItems, when } from "../src/version-view/rail";
import { changeCount, PlanPane, type Send } from "../src/version-view/plan";
import { serverPlans } from "../src/version-view/data";
import { MentionNames } from "../src/plan-view/slack";
import type { Plan, View } from "../src/version-view/types";
import { EMPTY_TREE, memorySource, planJson, revisionsJson, Session, WORKTREE, type Changes, type RawHistory, type RawPlan, type Sync } from "../src/versions/index";
import { draftSession, shaOf } from "./versions/history";
import { parseBlocks } from "../src/versions/blocks";
import { Differ } from "../src/versions/diff";
import { msgIndex, msgLabel } from "../src/version-view/render";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/versions-diff.json", import.meta.url), "utf8")) as {
  diff: SnapshotDiff;
  table: BlockDiff;
};
const src: ImageSrc = (ref) => ref.url;
const html = (node: React.ReactNode) => renderToStaticMarkup(<>{node}</>);
const thread = (slug: string) => fixture.diff.threads.find((t) => t.slug === slug)!;

/** `[tag, text]` of each `<ins>` / `<del>` in document order. */
const marks = (markup: string): [string, string][] =>
  [...markup.matchAll(/<(ins|del) class="tvv-(?:ins|del)">(.*?)<\/\1>/g)].map((m) => [m[1]!, m[2]!.replace(/<[^>]+>/g, "")]);

/** The text a block shows, tags stripped. */
const text = (markup: string) => markup.replace(/<[^>]+>/g, "");

describe("which side shows what", () => {
  it("segments: both sides keep unchanged text; A shows removals, B additions", () => {
    const ops: Op[] = ["eq", "del", "ins"];
    const sides: Side[] = ["both", "a", "b"];
    expect(sides.map((side) => ops.map((op) => shows(op, side)))).toEqual([
      [true, true, true],
      [true, true, false],
      [true, false, true],
    ]);
  });

  it("items: an added item isn't on side A, a removed one isn't on side B", () => {
    const ops: ItemOp[] = ["same", "edit", "ins", "del"];
    const sides: Side[] = ["both", "a", "b"];
    expect(sides.map((side) => ops.map((op) => itemShows(op, side)))).toEqual([
      [true, true, true, true],
      [true, true, false, true],
      [true, true, true, false],
    ]);
  });
});

describe("messages", () => {
  it("marks word changes inline, a link URL change as the same text removed and added", () => {
    const [op, reply] = thread("alpha").messages;
    expect([marks(html(<MessageView m={op!} label="[0]" side="both" src={src} />)), marks(html(<MessageView m={reply!} label="[1]" side="both" src={src} />))]).toEqual([
      [
        ["del", "link"],
        ["ins", "link"],
      ],
      [["ins", ", revised"]],
    ]);
  });

  it("shows the link's URL on each side", () => {
    const [op] = thread("alpha").messages;
    const hrefs = (side: Side) => [...html(<MessageView m={op!} label="[0]" side={side} src={src} />).matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect([hrefs("a"), hrefs("b")]).toEqual([["https://a.example/one"], ["https://a.example/two"]]);
  });

  it("renders each side as plain text with only its own marks", () => {
    const [, reply] = thread("alpha").messages;
    const side = (s: Side) => html(<BlockDiffView block={reply!.blocks[0]!} side={s} src={src} />);
    expect([text(side("a")), marks(side("a")), text(side("b")), marks(side("b"))]).toEqual([
      "Alpha reply one.",
      [],
      "Alpha reply one, revised.",
      [["ins", ", revised"]],
    ]);
  });

  it("labels added messages, and leaves them off side A", () => {
    const [, added] = thread("beta").messages;
    const head = (side: Side) => html(<MessageView m={added!} label="[1]" side={side} src={src} />).match(/<span class="tvv-badge[^"]*">([^<]*)<\/span>/)?.[1];
    expect([head("both"), head("b"), html(<BlockDiffView block={added!.blocks[0]!} side="a" src={src} />)]).toEqual(["added", undefined, ""]);
  });
});

describe("tables", () => {
  it("marks rows and cells: an edited cell, an added row", () => {
    const rows = (side: Side) =>
      [...html(<BlockDiffView block={fixture.table} side={side} src={src} />).matchAll(/<tr class="tvv-row-(\w+)"[^>]*>(.*?)<\/tr>/g)].map((m) => [
        m[1],
        [...m[2]!.matchAll(/<t[hd] class="tvv-cell-(\w+)[^"]*"[^>]*>(.*?)<\/t[hd]>/g)].map((c) => `${c[1]}:${text(c[2]!)}`),
      ]);
    expect([rows("both"), rows("a"), rows("b")]).toEqual([
      [
        ["same", ["same:name", "same:n"]],
        ["same", ["same:x", "same:1"]],
        ["edit", ["same:y", "edit:23"]],
        ["ins", ["ins:z", "ins:4"]],
      ],
      [
        ["same", ["same:name", "same:n"]],
        ["same", ["same:x", "same:1"]],
        ["edit", ["same:y", "edit:2"]],
      ],
      [
        ["same", ["same:name", "same:n"]],
        ["same", ["same:x", "same:1"]],
        ["edit", ["same:y", "edit:3"]],
        ["ins", ["ins:z", "ins:4"]],
      ],
    ]);
  });
});

describe("list items", () => {
  const item = (prefix: string, level: BlockDiff["level"], op: ItemOp = "same"): BlockDiff => ({
    op,
    kind: "item",
    level,
    segs: [
      { op: "eq", type: "text", text: prefix, prefix: true },
      { op: "eq", type: "text", text: "x" },
    ],
  });
  const marker = (markup: string) => markup.match(/<span class="tvv-marker">(.*?)<\/span><span/)![1]!.replace(/<[^>]+>/g, "");
  const indent = (markup: string) => markup.match(/margin-left:([^"]*)"/)![1]!;

  it("show Slack's bullet for their depth, or their number", () => {
    const blocks = [item("- ", 0), item("    * ", 1), item("        + ", 2), item("            - ", 3), item("1. ", 0), item("2) ", 1)];
    expect(blocks.map((b) => html(<BlockDiffView block={b} side="both" src={src} />)).map((m) => [marker(m), indent(m)])).toEqual([
      ["•", "0em"],
      ["◦", "1.5em"],
      ["▪", "3em"],
      ["•", "4.5em"],
      ["1.", "0em"],
      ["2.", "1.5em"],
    ]);
  });

  it("show their level before on side A and after on side B", () => {
    const b = item("    - ", [0, 1], "edit");
    expect((["a", "b", "both"] as Side[]).map((side) => [indent(html(<BlockDiffView block={b} side={side} src={src} />)), marker(html(<BlockDiffView block={b} side={side} src={src} />))])).toEqual([
      ["0em", "•"],
      ["1.5em", "◦"],
      ["1.5em", "◦"],
    ]);
  });

  it("mark a changed marker removed and added", () => {
    const b: BlockDiff = {
      op: "edit",
      kind: "item",
      level: 0,
      segs: [
        { op: "del", type: "text", text: "- ", prefix: true },
        { op: "ins", type: "text", text: "1. ", prefix: true },
        { op: "eq", type: "text", text: "x" },
      ],
    };
    expect(marks(html(<BlockDiffView block={b} side="both" src={src} />))).toEqual([
      ["del", "•"],
      ["ins", "1."],
    ]);
  });
});

describe("the fixture", () => {
  it("is the diff the Python side computes for the demo session", () => {
    expect([fixture.diff.summary, fixture.diff.threads.map((t) => [t.slug, t.op])]).toEqual([
      "alpha: 2 messages edited · beta: +1 message",
      [
        ["preamble", "same"],
        ["alpha", "edit"],
        ["beta", "edit"],
      ],
    ]);
  });
});

describe("highlights: merged or stacked by similarity", () => {
  const seg = (op: Op, text: string, prefix?: true): Seg => ({ op, type: "text", text, ...(prefix ? { prefix } : {}) });
  const draw = (block: BlockDiff, side: Side = "both", mergeAt = 0.7) =>
    html(
      <MergeAt.Provider value={mergeAt}>
        <BlockDiffView block={block} side={side} src={src} />
      </MergeAt.Provider>,
    );
  /** Each stacked line's color, and its text with changed words marked `[-…-]` / `{+…+}`. */
  const lines = (markup: string): [string, string][] =>
    [...markup.matchAll(/<div class="tvv-block[^"]* tvv-stacked tvv-stacked-(del|ins)"[^>]*>(.*?)<\/div>/g)].map((m) => [
      m[1]!,
      m[2]!.replace(/<del class="tvv-del">(.*?)<\/del>/g, "[-$1-]").replace(/<ins class="tvv-ins">(.*?)<\/ins>/g, "{+$1+}").replace(/<[^>]+>/g, ""),
    ]);
  const words: Seg[] = [seg("eq", "- ", true), seg("eq", "Rate "), seg("del", "nets out"), seg("ins", "splits the difference"), seg("eq", ".")];
  const edit = (sim?: number): BlockDiff => ({ op: "edit", kind: "item", level: 0, segs: words, ...(sim === undefined ? {} : { sim }) });
  const stacked = [
    ["del", "•Rate [-nets out-]."],
    ["ins", "•Rate {+splits the difference+}."],
  ];

  it("an edited item below the merge threshold shows its old line, then its new one, each marking only its own changed words", () => {
    expect(lines(draw(edit(0.6)))).toEqual(stacked);
  });

  it("an edited item at or above it stays one line with both sides' words, and no stacked lines", () => {
    const markup = draw(edit(0.7));
    expect([lines(markup), marks(markup)]).toEqual([
      [],
      [
        ["del", "nets out"],
        ["ins", "splits the difference"],
      ],
    ]);
  });

  it("side by side, each side shows its own line, however similar", () => {
    expect([lines(draw(edit(0.95), "a")), lines(draw(edit(0.95), "b"))]).toEqual([[stacked[0]], [stacked[1]]]);
  });

  it("without a score, an edit merges unless merging is off", () => {
    expect([lines(draw(edit())), lines(draw(edit(), "both", Infinity))]).toEqual([[], stacked]);
  });

  it("removed and added items mark the words that differ from the neighbor they pair with, else none", () => {
    const paired = (op: "del" | "ins"): BlockDiff => ({ op, kind: "item", level: 0, segs: [seg(op, "- ", true), seg(op, "whole item")], words });
    const alone: BlockDiff = { op: "del", kind: "item", level: 1, segs: [seg("del", "    - ", true), seg("del", "no counterpart")] };
    expect([lines(draw(paired("del"))), lines(draw(paired("ins"))), lines(draw(alone))]).toEqual([
      [["del", "•Rate [-nets out-]."]],
      [["ins", "•Rate {+splits the difference+}."]],
      [["del", "◦no counterpart"]],
    ]);
  });
});

describe("views: slack, source, blocks", () => {
  const msgs = fixture as unknown as { messages: { a: Messages; b: Messages }; rich: Messages };
  const blob: Blob = (sha, file) => `https://viewer.test/api/blob/${sha}/${file}`;
  const a = sideData(msgs.messages.a, blob);
  const b = sideData(msgs.messages.b, blob);
  const rich = sideData(msgs.rich, blob);
  /** A thread diff with no changes, for drawing one revision's thread on its own. */
  const unchanged = (t: SnapThread): ThreadDiff => ({
    slug: t.slug,
    op: "same",
    events: [],
    before: { file: t.file, state: t.state, target: t.target },
    after: { file: t.file, state: t.state, target: t.target },
    messages: t.messages.map((_, i) => ({ op: "same", a: i, b: i, moved: false, sender: null, icon: null, ids: [], blocks: [] })),
  });

  interface Drawn {
    name: string | null;
    index: string | null;
    op: string;
    removed: boolean;
    text: string;
  }
  /** Each Slack message drawn: its name (none when grouped under the one before), change, and text. */
  const slackMessages = (markup: string): Drawn[] =>
    markup
      .split('<div class="tvs-msg')
      .slice(1)
      .map((m) => ({
        name: m.match(/<span class="tvs-name">(.*?)<\/span>/)?.[1] ?? null,
        index: m.match(/<span class="tvs-index">(.*?)<\/span>/)?.[1] ?? null,
        op: m.match(/data-op="(\w+)"/)![1]!,
        removed: m.includes('data-removed="true"'),
        text: decode(text(m.split('<div class="tvs-divider">')[0]!.slice(m.indexOf('class="tvs-text"'))).replace(/^[^>]*>/, "")),
      }));
  const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
  const divider = (markup: string) => text(markup.match(/<div class="tvs-divider">.*?<\/div>/)?.[0] ?? "");

  it("slack: the thread pane, the session's name on its messages, others' replies under their names, consecutive ones grouped", () => {
    const [plan] = msgs.rich.threads;
    const markup = html(<SlackPane items={place(unchanged(plan!), rich, rich, "b")} side="b" target="#general" a={rich} b={rich} blob={blob} />);
    expect(slackMessages(markup).map(({ name, op, removed }) => ({ name, op, removed }))).toEqual([
      { name: "Test", op: "same", removed: false },
      { name: "Test", op: "same", removed: false },
      { name: "alice", op: "same", removed: false },
      { name: "Test", op: "same", removed: false },
    ]);
    expect([text(markup.match(/<div class="tvs-head">.*?<\/div>/)![0]), divider(markup)]).toEqual(["Thread#general", "3 replies"]);
  });

  it("slack: every message carries its `[n]`, a grouped one in its gutter, so a run from one sender still reads as messages", () => {
    const [plan] = msgs.rich.threads;
    const more = { ...plan!, messages: [...plan!.messages, plan!.messages[3]!, plan!.messages[3]!] };
    const grouped = sideData({ ...msgs.rich, threads: [more] }, blob);
    const markup = html(<SlackPane items={place(unchanged(more), grouped, grouped, "b")} side="b" target={null} a={grouped} b={grouped} blob={blob} />);
    expect([
      slackMessages(markup).map(({ name, index }) => [name, index]),
      [...markup.matchAll(/<div class="tvs-gutter">(.*?)<\/div>/g)].map((m) => m[1]!.replace(/<img[^>]*>|<span class="tvs-avatar[^"]*"[^>]*>.*?<\/span>/, "<avatar>")),
    ]).toEqual([
      [["Test", "[0]"], ["Test", "[1]"], ["alice", "[2]"], ["Test", "[3]"], [null, "[4]"], [null, "[5]"]],
      ["<avatar>", "<avatar>", "<avatar>", "<avatar>", '<span class="tvs-index">[4]</span>', '<span class="tvs-index">[5]</span>'],
    ]);
  });

  it("slack: bodies are the payloads' Block Kit: a list's bullets, a table, standard emoji as characters, custom ones as images", () => {
    const [plan] = msgs.rich.threads;
    const markup = html(<SlackPane items={place(unchanged(plan!), rich, rich, "b")} side="b" target={null} a={rich} b={rich} blob={blob} />);
    const steps = markup.split('<div class="tvs-msg')[2]!;
    expect([
      slackMessages(markup)[0]!.text,
      [...steps.matchAll(/<(ul|ol)\b[^>]*>/g)].map((m) => m[0]),
      [...steps.matchAll(/<img class="tpv-emoji" src="([^"]+)"/g)].map((m) => m[1]),
      [...steps.matchAll(/<td\b[^>]*>(.*?)<\/td>/g)].map((m) => text(m[1]!)),
    ]).toEqual([
      "Plan 🎉 for the week",
      ["<ul>", '<ul style="margin-left:1.5em;list-style-type:circle">', "<ul>"],
      [`https://viewer.test/api/blob/${"f".repeat(40)}/emoji-custom.png`],
      ["name", "n", "x", "1", "y", "2"],
    ]);
  });

  it("slack: a reactions line draws as the session's own reactions, standard and custom; the payload leaves it out", () => {
    const [plan] = msgs.rich.threads;
    const markup = html(<SlackPane items={place(unchanged(plan!), rich, rich, "b")} side="b" target={null} a={rich} b={rich} blob={blob} />);
    const thanks = markup.split('<div class="tvs-msg').at(-1)!;
    const pills = [...thanks.matchAll(/<span class="tvs-reaction">(.*?)<span class="tvs-reaction-count">(\d+)<\/span><\/span>/g)].map((m) => [m[1]!.match(/src="([^"]+)"/)?.[1] ?? text(m[1]!), m[2]]);
    expect([slackMessages(markup).at(-1)!.text.split("👍")[0], pills]).toEqual([
      "Thanks!",
      [
        ["👍", "1"],
        [`https://viewer.test/api/blob/${"f".repeat(40)}/emoji-custom.png`, "1"],
      ],
    ]);
  });

  it("slack, rendered: the after side, changed messages marked; an added reply counts", () => {
    const d = fixture.diff;
    const markup = html(<Views d={d} view="slack" split={false} a={a} b={b} blob={blob} />);
    const threads = markup.split('<section id="thread-').slice(1);
    expect(threads.map((t) => [t.slice(0, t.indexOf('"')), slackMessages(t).map(({ op, text }) => `${op}: ${text}`), divider(t)])).toEqual([
      ["preamble", ["same: Intro line."], ""],
      ["alpha", ["edit: Alpha OP with a link.", "edit: Alpha reply one, revised."], "1 reply"],
      ["beta", ["same: Beta OP.", "ins: Beta reply."], "1 reply"],
    ]);
  });

  it("slack, rendered: a removed reply stays where it was, faded, and isn't counted", () => {
    const beta = fixture.diff.threads.find((t) => t.slug === "beta")!;
    const reversed: ThreadDiff = { ...beta, messages: [{ ...beta.messages[0]!, op: "same" }, { ...beta.messages[1]!, op: "del", a: 1, b: null }] };
    const markup = html(<SlackPane items={place(reversed, b, a, "both")} side="both" target={null} a={b} b={a} blob={blob} />);
    expect([slackMessages(markup).map(({ op, removed, text }) => ({ op, removed, text })), divider(markup)]).toEqual([
      [
        { op: "same", removed: false, text: "Beta OP." },
        { op: "del", removed: true, text: "Beta reply." },
      ],
      "0 replies",
    ]);
  });

  it("slack, split: a pane per side", () => {
    const d = { ...fixture.diff, threads: [fixture.diff.threads.find((t) => t.slug === "beta")!] };
    const markup = html(<Views d={d} view="slack" split a={a} b={b} blob={blob} />);
    const panes = markup.split('<div class="tvs-pane">').slice(1);
    expect(panes.map((p) => [slackMessages(p).map(({ op, text }) => `${op}: ${text}`), divider(p)])).toEqual([
      [["same: Beta OP."], ""],
      [["same: Beta OP.", "ins: Beta reply."], "1 reply"],
    ]);
  });

  it("source and blocks: each message as stored, and as `post` would send it", () => {
    const d = { ...fixture.diff, threads: [fixture.diff.threads.find((t) => t.slug === "alpha")!] };
    const cards = (markup: string) => [...markup.matchAll(/<pre class="tvx-(?:src|json)">([\s\S]*?)<\/pre>/g)].map((m) => decode(m[1]!));
    expect(cards(html(<Views d={d} view="source" split={false} a={a} b={b} blob={blob} />))).toEqual([
      "Alpha OP with a [link](https://a.example/two).",
      "Alpha reply one, revised.",
    ]);
    expect(cards(html(<Views d={d} view="blocks" split a={a} b={b} blob={blob} />)).map((c) => JSON.parse(c).text)).toEqual([
      "Alpha OP with a <https://a.example/one|link>.",
      "Alpha OP with a <https://a.example/two|link>.",
      "Alpha reply one.",
      "Alpha reply one, revised.",
    ]);
  });

  it("times come from prod's message id, else staging's; a draft has none", () => {
    const at = (ts: number) => new Date(ts * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    expect([msgTime([]), msgTime(["staging:1797000000.1"]), msgTime(["staging:1797000000.1", "prod:1797003600.2"])]).toEqual([null, at(1797000000.1), at(1797003600.2)]);
  });

  it("names: a sender's, without its @; else the session's", () => {
    const m = (sender: string | null): SnapMessage => ({ md: "", sender, icon: null, ids: [], reactions: [], payload: null });
    expect([nameOf(m("@alice"), "Me"), nameOf(m("Bot profile"), "Me"), nameOf(m(null), "Me"), nameOf(m(null), null)]).toEqual(["alice", "Bot profile", "Me", "you"]);
  });

  it("session images in blocks point at the server; hosted ones stay", () => {
    const blocks = [
      { type: "image", image_url: "chart.png", alt_text: "c" },
      { type: "image", image_url: "https://x.test/a.png", alt_text: "a" },
    ];
    expect(localize(blocks, "s1", blob).map((b) => (b as { image_url: string }).image_url)).toEqual(["https://viewer.test/api/blob/s1/chart.png", "https://x.test/a.png"]);
  });
});

describe("the rail", () => {
  /** `draftSession`'s versions, as `/api/revisions` sends them. */
  const revisions = revisionsJson(new Session(memorySource(draftSession()))).revisions as Revision[];
  const unescape = (h: string) => h.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  /**
   * The rail, read back: its head's bookkeeping line, then each version as `[badge · ref …] title`, then ` / subject`
   * when the commit's is its author's own, then its snippet with `{+added+}` / `[-removed-]` marks; flags first (`>`
   * selected, `~` whitespace only, `·` bookkeeping). Times are left out (they're relative to now).
   */
  const railProps: Parameters<typeof Rail>[0] = {
    revisions,
    session: "digest",
    b: undefined,
    base: undefined,
    gist: "g",
    hidden: 0,
    showAll: true,
    setShowAll: () => {},
    filter: "",
    setFilter: () => {},
    filterRef: { current: null },
    onSelect: () => {},
  };
  const read = (props: Partial<Parameters<typeof Rail>[0]> = {}) => {
    const markup = renderToStaticMarkup(<Rail {...railProps} {...props} />);
    const head = /<div class="tvv-hint tvv-bookkeeping">([\s\S]*?)<\/div>/.exec(markup)?.[1];
    const items = [...markup.matchAll(/<li ([^>]*)>([\s\S]*?)<\/li>/g)].map(([, attrs, body]) => {
      const badges = [...body!.matchAll(/<span class="tvv-(?:kind|ref) [^"]*">([^<]*)<\/span>/g)].map((m) => m[1]);
      const title = /<span class="tvv-rev-title">([^<]*)<\/span>/.exec(body!)![1];
      const own = /<div class="tvv-rev-subject">([^<]*)<\/div>/.exec(body!)?.[1];
      const snip = /<div class="tvv-rev-snippet">([\s\S]*?)<\/div>/.exec(body!)?.[1];
      const marked = snip?.replace(/<ins class="tvv-ins">(.*?)<\/ins>/g, "{+$1+}").replace(/<del class="tvv-del">(.*?)<\/del>/g, "[-$1-]").replace(/<[^>]+>/g, "");
      const flags = [attrs!.includes('aria-selected="true"') && ">", attrs!.includes("data-ws-only") && "~", attrs!.includes("data-bookkeeping") && "·"].filter(Boolean).join("");
      return unescape(`${flags ? `${flags} ` : ""}[${badges.join(" · ")}] ${title}${own ? ` / ${own}` : ""}${marked ? ` ${marked}` : ""}`);
    });
    return head === undefined ? items : [`(${unescape(head.replace(/<[^>]+>/g, ""))})`, ...items];
  };

  it("says each version in words: what happened, what changed, its own subject, the first change's words", () => {
    expect(read({ b: shaOf(5) })).toEqual([
      "(Showing bookkeeping versions · hide)",
      "~ [local edits] Whitespace only",
      "[from Slack · staging · in staging] Pulled from Slack: [2] edited, [4] added “{+Eval: 334 GPU-h, all on the shared pool this week.+}”",
      "> [to Slack · staging · gist ✓] Sent to staging: [0] edited, [1] edited, [3] added “Weekly usage: 1,{+345+} GPU-hours across 57…”",
      "[local edit] Edited: [0] edited, [1] rewritten, [3] added / tighten the numbers, add sweeps “Weekly usage: 1,{+345+} GPU-hours across 57…”",
      "[to Slack · staging] Sent to staging: 3 messages “{+Weekly usage: 1,234 GPU-hours across 56 jobs.+}”",
      "· [local edit] Edited — digest: state – → draft / thrds.yml: digest is a draft",
      "[local edit] Draft created: 3 messages / draft the weekly digest “{+Weekly usage: 1,234 GPU-hours across 56 jobs.+}”",
      "· [created] Created — no message changes",
    ]);
  });

  it("hides bookkeeping versions until asked: the working tree, and every event in Slack, always show", () => {
    expect([revisions.filter(isBookkeeping).map((r) => r.message), read({ revisions: revisions.filter((r) => !isBookkeeping(r)), hidden: 2, showAll: false })[0]]).toEqual([
      ["thrds.yml: digest is a draft", "thrds: init digest"],
      "(2 bookkeeping versions hidden · show)",
    ]);
  });

  it("lists changes across threads by thread, and counts past three; a split or merge names the other message", () => {
    const none: Changes = { messages: [], added: [], removed: [], renamed: [], reordered: [], snippet: null, bookkeeping: false };
    const m = (slug: string, index: number, op: "edit" | "ins" | "del") => ({ slug, index, op });
    expect([
      changeList({ ...none, messages: [{ slug: "a", index: 2, op: "split", other: 1 }, { slug: "a", index: 4, op: "merged", other: 3 }] }),
      changeList({ ...none, messages: [m("alpha", 0, "edit"), m("beta", 1, "ins")] }),
      changeList({ ...none, messages: [m("a", 1, "edit"), m("a", 2, "edit"), m("a", 3, "del"), m("a", 4, "ins"), m("a", 5, "ins")] }),
      changeList({ ...none, added: [{ slug: "a", messages: 2 }, { slug: "b", messages: 1 }] }),
      changeList({ ...none, messages: [m("a", 1, "edit")], added: [{ slug: "b", messages: 1 }], removed: ["c"], renamed: [{ from: "d", to: "e" }] }),
    ]).toEqual([
      "[2] split off [1], [4] merged into [3]",
      "alpha [0] edited, beta [1] added",
      "[1] edited, [2] edited, [3] removed, +2 more",
      "2 threads, 3 messages",
      "a [1] edited, new thread b (1 message), thread c removed, +1 more",
    ]);
  });

  it("names each kind in words; refs say where the content is, `HEAD` and `upstream` nothing", () => {
    const kinds = [
      ["thrds: promote alpha → #general", "promote"],
      ["thrds: adopt digest (staging: D0SELF @ 1.0)", "adopt"],
      ["thrds: fetch staging", "fetch"],
      ["thrds: migrate demo.md → per-thread files", "migrate"],
      ["thrds: reorder", "reorder"],
    ].map(([message, kind]) => {
      const k = kindInfo({ sha: "abc", kind: kind!, message: message! });
      return [k.badge, k.action];
    });
    expect([kinds, refBadges(["HEAD", "upstream", "staging", "prod", "g/main", "v1"], "g").map((x) => x.label), refBadges(["g/main"], null).map((x) => x.label)]).toEqual([
      [
        ["posted", "Posted to #general"],
        ["adopted", "Adopted from Slack"],
        ["Slack record", "Recorded Slack's state"],
        ["reorganized", "Split into thread files"],
        ["reordered", "Reordered threads"],
      ],
      ["in staging", "in prod", "gist ✓", "v1"],
      ["g/main"],
    ]);
  });

  it("says in its head where Slack and the gist mirror stand: matching, differing by what a push would send, versions behind", () => {
    const none: Changes = { messages: [], added: [], removed: [], renamed: [], reordered: [], snippet: null, bookkeeping: false };
    const t = 1796104800;
    const sync: Sync = {
      gist: { ref: "g/main", behind: 2 },
      remotes: [
        { name: "staging", sha: "s", time: t, changes: { ...none, bookkeeping: true } },
        { name: "prod", sha: "p", time: t, changes: { ...none, messages: [{ slug: "news", index: 0, op: "edit" }] } },
      ],
    };
    const head = /<div class="tvv-hint tvv-sync">([\s\S]*?)<\/div>/.exec(renderToStaticMarkup(<Rail {...railProps} sync={sync} />))?.[1]?.replace(/<[^>]+>/g, "");
    const seen = `as thrds last saw it change (${when(t)})`;
    const spacing = syncItems({ gist: null, remotes: [{ name: "staging", sha: "s", time: t, changes: { ...none, bookkeeping: true, wsOnly: true } }] });
    expect([head, syncItems(sync), syncItems({ gist: { ref: "g/main", behind: null }, remotes: [] }).map((x) => x.label), syncItems({ gist: { ref: "g/main", behind: 0 }, remotes: [] }), spacing]).toEqual([
      "staging matches · prod differs: [0] edited · gist: 2 versions behind",
      [
        { label: "staging matches", tip: `Staging (your self-DM, or a private channel) shows the drafts as they are here, ${seen}.`, differs: false },
        { label: "prod differs: [0] edited", tip: `The threads' channels showed the posted threads differently, ${seen}: a push to prod would send these changes.`, differs: true },
        { label: "gist: 2 versions behind", tip: "The gist mirror (the session's shared link, g/main) has an older version, 2 commits back.", differs: true },
      ],
      ["gist: not in this history"],
      // Up to date: the newest entry's "gist ✓" says so.
      [],
      [{ label: "staging: spacing differs", tip: `Staging (your self-DM, or a private channel) showed the drafts with different spacing (a trailing space, say) and nothing else changed, ${seen}.`, differs: true }],
    ]);
  });

  it("says what a push is compared with: the last sync with its target, or nothing for the first", () => {
    const push = (since: string | undefined) => ({ ...revisions.find((r) => r.sha === shaOf(5))!, since });
    const pull = revisions.find((r) => r.kind === "pull")!;
    expect([baseWords(push(shaOf(3))), baseWords(push(EMPTY_TREE)), baseWords(push(undefined)), revTitle({ ...push(shaOf(3)), changes: { ...push(shaOf(3)).changes!, messages: [], bookkeeping: true } }), revTitle({ ...pull, changes: { ...pull.changes!, messages: [], bookkeeping: true } })]).toEqual([
      "the last sync with staging",
      "nothing (the first push sent it all)",
      "the version before",
      "Sent to staging: nothing new",
      "Pulled from Slack: no message changes",
    ]);
  });
});

describe("a plan", () => {
  // `build_demo`'s session, for the engine; the plan is what `/api/plan` would send for a push of `beta`.
  const demo = JSON.parse(readFileSync(new URL("./fixtures/versions-engine/demo.json", import.meta.url), "utf8")) as { raw: RawHistory };
  const head = demo.raw.revisions[0]!.sha;
  const raw: RawPlan = {
    kind: "push",
    remote: "staging",
    channel: "D0SELF",
    revision: head,
    stamp: null,
    threads: [
      {
        slug: "beta",
        file: "01-beta.md",
        ts: "1.0",
        // In the order the sync runs them: deletes first.
        actions: [
          { type: "delete", index: 3, ts: "1.3", content: null, prior: "Gone reply" },
          { type: "skip", index: 0, ts: "1.0", content: "Beta OP.", prior: null },
          { type: "edit", index: 1, ts: "1.1", content: "Beta reply, now revised.", prior: "Beta reply." },
          { type: "post", index: 2, ts: null, content: "A new reply", prior: null },
        ],
      },
    ],
    deleted: [],
    warnings: [],
    notes: [],
  };
  const plan = planJson(new Session(memorySource(demo.raw)), raw, { me: "Test" }) as unknown as Plan;
  const blob: Blob = (sha, file) => `/api/blob/${sha}/${file}`;
  const markup = (view: View) =>
    renderToStaticMarkup(<PlanPane plan={plan} view={view} stale={false} fetching={false} blob={blob} src={src} onRefresh={() => {}} onClose={() => {}} />);
  const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  /** A side's blocks as text, with git's word-diff marks (`[-removed-]`, `{+added+}`). */
  const marked = (h: string) => text(h.replace(/<del class="tvv-del">(.*?)<\/del>/g, "[-$1-]").replace(/<ins class="tvv-ins">(.*?)<\/ins>/g, "{+$1+}"));
  /** Each action drawn: its head, and its sides (what Slack has, what would be sent) as `op:text`, its marks
   * included, `null` where there's none. */
  const drawn = (h: string) =>
    h
      .split('<div class="tvp-action" ')
      .slice(1)
      .map((chunk) => ({
        head: text(/<div class="tvp-action-head">(.*?)<\/div>/.exec(chunk)![1]!),
        sides: chunk
          .split(/(?=<div class="tvv-split-empty">|<div class="tpv-message tvv-message )/)
          .slice(1)
          .map((side) =>
            side.startsWith('<div class="tvv-split-empty">') ? null : `${/tvv-msg-(\w+)/.exec(side)![1]}:${marked(side.slice(side.indexOf('<div class="tvv-block')))}`,
          ),
      }));

  it("draws each change with what Slack has beside what would be sent, each side's changes marked, in message order, unchanged ones folded", () => {
    const h = markup("slack");
    expect([text(/<div class="tvp-thread-head">(.*?)<\/div>/.exec(h)![1]!), drawn(h)]).toEqual([
      "01-beta.md 1.0 3 to send 1 unchanged",
      [
        { head: "EDIT [1] 1.1", sides: ["edit:Beta reply.", "edit:Beta reply{+, now revised+}."] },
        { head: "POST [2]", sides: [null, "ins:A new reply"] },
        { head: "DELETE [3] 1.3", sides: ["del:Gone reply", null] },
      ],
    ]);
  });

  it("in the compact view, draws each change as one diff: an edit's changed words, a whole message added or removed", () => {
    const h = markup("compact");
    expect([[...h.matchAll(/class="tpv-message tvv-message tvv-msg-(\w+)"/g)].map((m) => m[1]), marks(h)]).toEqual([
      ["edit", "ins", "del"],
      [["ins", ", now revised"]],
    ]);
  });

  describe("pushed from the page", () => {
    const pane = (send: Send | undefined, stale = false) =>
      renderToStaticMarkup(<PlanPane plan={plan} view="compact" stale={stale} fetching={false} blob={blob} src={src} onRefresh={() => {}} onClose={() => {}} send={send} />);
    /** The push button: whether it's disabled, and its label; `null` when there's none. */
    const button = (h: string) => {
      const m = /<button type="button" class="tpv-btn tvp-send"( disabled="")?>([^<]+)<\/button>/.exec(h);
      return m === null ? null : [m[1] !== undefined, m[2]];
    };
    const idle: Send = { onSend: () => {}, sending: false, outcome: null };

    it("offers a push only where the server allows one, and not for a stale plan or while one runs", () => {
      expect([button(pane(undefined)), button(pane(idle)), button(pane(idle, true)), button(pane({ ...idle, sending: true }))]).toEqual([
        null,
        [false, "push"],
        [true, "push"],
        [true, "pushing…"],
      ]);
      expect(changeCount(plan)).toBe(3);
    });

    it("with nothing to send to Slack, pushes only to bring a gist mirror that's behind up to date", () => {
      const nothing: Plan = { ...plan, threads: plan.threads.map((t) => ({ ...t, actions: t.actions.filter((a) => a.type === "skip") })), deleted: [] };
      const at = (gistBehind: number) =>
        renderToStaticMarkup(<PlanPane plan={nothing} view="compact" stale={false} fetching={false} blob={blob} src={src} onRefresh={() => {}} onClose={() => {}} send={idle} gistBehind={gistBehind} />);
      expect([changeCount(nothing), button(at(0)), button(at(2))]).toEqual([0, [true, "push"], [false, "push"]]);
    });

    it("shows what `slck push` printed, or why it didn't send", () => {
      const sent = pane({ ...idle, outcome: { kind: "sent", lines: ["pushed to staging: channel=D0SELF", "  beta: 1.0", "    edit [1]"] } });
      const failed = pane({ ...idle, outcome: { kind: "failed", error: "`slck push` exited 1", lines: ["Error: staging changed since the last pull"] } });
      expect([
        text(/<div class="tvp-sent">([\s\S]*?)<\/div>/.exec(sent)![1]!),
        /<div class="tvp-warn">([^<]*)<\/div>/.exec(failed)![1],
      ]).toEqual(["pushed pushed to staging: channel=D0SELF beta: 1.0 edit [1]", "`slck push` exited 1\nError: staging changed since the last pull"]);
    });
  });
});

describe("mentions", () => {
  // A plan's edit that mentions a user the session names and one it doesn't (`thrds.yml`'s `user_names`).
  const demo = JSON.parse(readFileSync(new URL("./fixtures/versions-engine/demo.json", import.meta.url), "utf8")) as { raw: RawHistory };
  const content = "Beta reply, for <@U0ALEX> and <@U0GONE>.";
  const raw: RawPlan = {
    kind: "push",
    remote: "staging",
    channel: "D0SELF",
    revision: demo.raw.revisions[0]!.sha,
    stamp: null,
    threads: [{ slug: "beta", file: "01-beta.md", ts: "1.0", actions: [{ type: "edit", index: 1, ts: "1.1", content, prior: "Beta reply." }] }],
    deleted: [],
    warnings: [],
    notes: [],
  };
  const plan = planJson(new Session(memorySource(demo.raw)), raw, { me: "Test" }) as unknown as Plan;
  const markup = (view: View) =>
    renderToStaticMarkup(
      <MentionNames.Provider value={{ U0ALEX: "Alex Doe" }}>
        <PlanPane plan={plan} view={view} stale={false} fetching={false} blob={(sha, file) => `/api/blob/${sha}/${file}`} src={src} onRefresh={() => {}} onClose={() => {}} />
      </MentionNames.Provider>,
    );
  const mentions = (h: string) => [...h.matchAll(/<span class="tpv-mention">(.*?)<\/span>/g)].map((m) => m[1]);

  it("draw a named user by name and another by id, in the views that render", () => {
    expect([mentions(markup("slack")), mentions(markup("compact"))]).toEqual([
      ["@Alex Doe", "@U0GONE"],
      ["@Alex Doe", "@U0GONE"],
    ]);
  });

  it("stay as written in the source view", () => {
    const h = markup("source");
    expect([mentions(h), [...h.matchAll(/<pre class="tvx-src">([\s\S]*?)<\/pre>/g)].map((m) => m[1]!.replace(/&lt;/g, "<").replace(/&gt;/g, ">"))]).toEqual([
      [],
      ["Beta reply.", content],
    ]);
  });
});

describe("`serverPlans().push`", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const answer = (status: number, body: object) => {
    const sent: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    });
    return sent;
  };

  it("POSTs the remote and the plan's digest as JSON, and reads the lines `slck push` printed", async () => {
    const sent = answer(200, { lines: ["pushed to staging: channel=D0SELF"] });
    const out = await serverPlans("http://viewer.test").push("staging", "d1");
    expect([out, sent.map(({ url, init }) => [url, init.method, init.headers, init.body])]).toEqual([
      { kind: "sent", lines: ["pushed to staging: channel=D0SELF"] },
      [["http://viewer.test/api/push", "POST", { "Content-Type": "application/json" }, '{"remote":"staging","digest":"d1"}']],
    ]);
  });

  it("reads a 409 as stale, with the fresh plan, and any other refusal as failed", async () => {
    const fresh = { kind: "push", remote: "staging", channel: "D0SELF", revision: "WORKTREE", stamp: "s2", threads: [], deleted: [], warnings: [], notes: [], digest: "d2" };
    answer(409, { error: "the plan changed since the page showed it: read it again", plan: fresh });
    const stale = await serverPlans().push("staging", "d1");
    answer(502, { error: "`slck push` exited 1", lines: ["Error: no"] });
    const failed = await serverPlans().push("staging", "d1");
    answer(403, { error: "a push from another origin (https://example.com)" });
    const refused = await serverPlans().push("staging", "d1");
    expect([stale, failed, refused]).toEqual([
      { kind: "stale", error: "the plan changed since the page showed it: read it again", plan: fresh },
      { kind: "failed", error: "`slck push` exited 1", lines: ["Error: no"] },
      { kind: "failed", error: "a push from another origin (https://example.com)", lines: [] },
    ]);
  });
});

describe("blocks moved between messages", () => {
  const msg = (md: string) => ({ md, blocks: parseBlocks(md), sender: null, icon: null, ids: [] });
  const th = (...mds: string[]) => ({ slug: "t", index: 1, file: "01-t.md", messages: mds.map(msg), state: "draft", target: null, error: null });
  const op = "Intro paragraph that stays put.";
  const note = "I sent you an invite, so the bus factor is now above one.";
  const draw = (b: string, side: Side) => {
    const t = new Differ().threadDiff(th(`${op}\n\n${note}`, "Next reply."), th(op, b, "Next reply.")) as unknown as ThreadDiff;
    return t.messages
      .filter((m) => itemShows(m.op, side))
      .map((m) => renderToStaticMarkup(<MessageView m={m} label={msgLabel(msgIndex(m))} side={side} emoji={{}} src={src} />))
      .map((h) => h.replace(/<(div|span|del|ins)[^>]*class="([^"]*)"[^>]*>/g, "<$2>").replace(/<\/(div|span|del|ins)>/g, "|").replace(/\|+/g, "|"));
  };

  it("a split draws the moved paragraph once, where it went, with notes either way; on the old side of `split`, where it was", () => {
    expect([draw(note, "both"), draw(note, "a")]).toEqual([
      [
        "<tpv-message tvv-message tvv-msg-edit><tvv-msg-head><tvv-msg-label>[0]|<tvv-badge tvv-op-badge-edit>edited|<tvv-block tvv-para tvv-op-same>Intro paragraph that stays put.|<tvv-moved-note tvv-moved-out>moved to [1] ↴|",
        "<tpv-message tvv-message tvv-msg-ins><tvv-msg-head><tvv-msg-label>[1]|<tvv-badge tvv-op-badge-moved>split off [0]|<tvv-moved-note tvv-moved-in>↳ moved from [0]|<tvv-block tvv-para tvv-op-same tvv-moved>I sent you an invite, so the bus factor is now above one.|",
        "<tpv-message tvv-message tvv-msg-same><tvv-msg-head><tvv-msg-label>[2]|<tvv-block tvv-para tvv-op-same>Next reply.|",
      ],
      [
        "<tpv-message tvv-message tvv-msg-edit><tvv-msg-head><tvv-msg-label>[0]|<tvv-block tvv-para tvv-op-same>Intro paragraph that stays put.|<tvv-moved-note tvv-moved-out>moved to [1] ↴|<tvv-block tvv-para tvv-op-same tvv-moved>I sent you an invite, so the bus factor is now above one.|",
        "<tpv-message tvv-message tvv-msg-same><tvv-msg-head><tvv-msg-label>[2]|<tvv-block tvv-para tvv-op-same>Next reply.|",
      ],
    ]);
  });

  it("a paragraph that changed on the way draws its changed words where it went", () => {
    expect(draw("I sent you an invite, so the [bus factor](https://example.com/bf) is now above one.", "both")[1]).toEqual(
      "<tpv-message tvv-message tvv-msg-ins><tvv-msg-head><tvv-msg-label>[1]|<tvv-badge tvv-op-badge-ins>added|<tvv-moved-note tvv-moved-in>↳ moved from [0]|" +
        '<tvv-block tvv-para tvv-op-edit tvv-moved>I sent you an invite, so the <tvv-del>bus factor |<tvv-ins><span><a href="https://example.com/bf" target="_blank" rel="noreferrer">bus factor</a>|<tvv-ins> |is now above one.|',
    );
  });
});
