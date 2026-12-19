/**
 * The version viewer's rendering of a diff, against real `thrds.versions` output (`fixtures/versions-diff.json`,
 * written by the Python repo's `scripts/versions_ts_fixtures.py`).
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BlockDiffView, itemShows, MessageView, shows, type ImageSrc } from "../src/version-view/render";
import type { BlockDiff, ItemOp, Op, Side, SnapshotDiff } from "../src/version-view/types";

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
