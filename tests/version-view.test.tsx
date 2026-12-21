/**
 * The version viewer's rendering of a diff, against real `thrds.versions` output (`fixtures/versions-diff.json`,
 * written by the Python repo's `scripts/versions_ts_fixtures.py`).
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BlockDiffView, GitHubStyle, itemShows, MessageView, shows, type ImageSrc } from "../src/version-view/render";
import type { BlockDiff, ItemOp, Op, Seg, Side, SnapshotDiff } from "../src/version-view/types";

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
    expect([marks(html(<MessageView m={op!} label="#1" side="both" src={src} />)), marks(html(<MessageView m={reply!} label="#2" side="both" src={src} />))]).toEqual([
      [
        ["del", "link"],
        ["ins", "link"],
      ],
      [["ins", ", revised"]],
    ]);
  });

  it("shows the link's URL on each side", () => {
    const [op] = thread("alpha").messages;
    const hrefs = (side: Side) => [...html(<MessageView m={op!} label="#1" side={side} src={src} />).matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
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
    const head = (side: Side) => html(<MessageView m={added!} label="#2" side={side} src={src} />).match(/<span class="tvv-badge[^"]*">([^<]*)<\/span>/)?.[1];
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

describe("GitHub-style highlights", () => {
  const seg = (op: Op, text: string, prefix?: true): Seg => ({ op, type: "text", text, ...(prefix ? { prefix } : {}) });
  const gh = (block: BlockDiff, side: Side = "both") =>
    html(
      <GitHubStyle.Provider value={true}>
        <BlockDiffView block={block} side={side} src={src} />
      </GitHubStyle.Provider>,
    );
  /** Each line's GitHub-style color, and its text with changed words marked `[-…-]` / `{+…+}`. */
  const lines = (markup: string): [string, string][] =>
    [...markup.matchAll(/<div class="tvv-block[^"]* tvv-gh tvv-gh-(del|ins)"[^>]*>(.*?)<\/div>/g)].map((m) => [
      m[1]!,
      m[2]!.replace(/<del class="tvv-del">(.*?)<\/del>/g, "[-$1-]").replace(/<ins class="tvv-ins">(.*?)<\/ins>/g, "{+$1+}").replace(/<[^>]+>/g, ""),
    ]);
  const words: Seg[] = [seg("eq", "- ", true), seg("eq", "Rate "), seg("del", "nets out"), seg("ins", "splits the difference"), seg("eq", ".")];

  it("an edited item shows its old line, then its new one, each marking only its own changed words", () => {
    const block: BlockDiff = { op: "edit", kind: "item", level: 0, segs: words };
    expect(lines(gh(block))).toEqual([
      ["del", "•Rate [-nets out-]."],
      ["ins", "•Rate {+splits the difference+}."],
    ]);
    expect([lines(gh(block, "a")), lines(gh(block, "b"))]).toEqual([[["del", "•Rate [-nets out-]."]], [["ins", "•Rate {+splits the difference+}."]]]);
  });

  it("removed and added items mark the words that differ from the neighbor they pair with, else none", () => {
    const paired = (op: "del" | "ins"): BlockDiff => ({ op, kind: "item", level: 0, segs: [seg(op, "- ", true), seg(op, "whole item")], words });
    const alone: BlockDiff = { op: "del", kind: "item", level: 1, segs: [seg("del", "    - ", true), seg("del", "no counterpart")] };
    expect([lines(gh(paired("del"))), lines(gh(paired("ins"))), lines(gh(alone))]).toEqual([
      [["del", "•Rate [-nets out-]."]],
      [["ins", "•Rate {+splits the difference+}."]],
      [["del", "◦no counterpart"]],
    ]);
  });

  it("is off by default: an edited item stays one line with both sides' words", () => {
    expect(marks(html(<BlockDiffView block={{ op: "edit", kind: "item", level: 0, segs: words }} side="both" src={src} />))).toEqual([
      ["del", "nets out"],
      ["ins", "splits the difference"],
    ]);
  });
});

