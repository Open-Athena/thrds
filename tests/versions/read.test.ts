import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cellMarkdown, messageMarkdown, renderElements, toMarkdown, type Json } from "../../src/versions/read";

/** What `thrds.mrkdwn.to_markdown`, `thrds.richtext.render_elements` and `thrds.tableblock.cell_markdown` gave for
 * every input the Python reader's own tests pass them (`scripts/read_ts_fixtures.py`, on the `py` branch). */
const fixtures = JSON.parse(readFileSync(new URL("../fixtures/slack-read.json", import.meta.url), "utf8")) as {
  to_markdown: { in: string; out: string }[];
  render_elements: { in: Json[]; out: string }[];
  cell_markdown: { in: Json; header: boolean; out: string }[];
};

describe("reads Slack's stored form as `slck pull` does", () => {
  it("mrkdwn, as `to_markdown`", () => {
    expect(fixtures.to_markdown.map((c) => toMarkdown(c.in))).toEqual(fixtures.to_markdown.map((c) => c.out));
  });
  it("`rich_text` elements, as `render_elements`", () => {
    expect(fixtures.render_elements.map((c) => renderElements(c.in))).toEqual(fixtures.render_elements.map((c) => c.out));
  });
  it("table cells, as `cell_markdown`", () => {
    expect(fixtures.cell_markdown.map((c) => cellMarkdown(c.in, c.header))).toEqual(fixtures.cell_markdown.map((c) => c.out));
  });
});

describe("`messageMarkdown`: a message's body, from whichever part holds it", () => {
  const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });
  it("reads an app's sections, its footer and its images; Slack's parse of what was typed; else `text`", () => {
    expect([
      messageMarkdown({
        text: "fallback",
        blocks: [
          section("*Usage* 1,234 GPU-h"),
          section("by queue: <https://e.example/q|queues>"),
          { type: "context", elements: [{ type: "mrkdwn", text: "_as of_ Mon" }, { type: "image", image_url: "https://e.example/i.png", alt_text: "i" }] },
          { type: "image", image_url: "https://e.example/plot.png", alt_text: "plot" },
        ],
      }),
      messageMarkdown({
        text: "typed *here*",
        blocks: [{ type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "typed " }, { type: "text", text: "here", style: { bold: true } }] }] }],
      }),
      messageMarkdown({ text: "plain &amp; <https://e.example|e.example> :tada:", blocks: null }),
      messageMarkdown({
        text: "t",
        blocks: [
          { type: "header", text: { type: "plain_text", text: "Weekly" } },
          section("body"),
          { type: "divider" },
          { type: "table", rows: [[{ type: "raw_text", text: "a" }, { type: "raw_text", text: "b" }], [{ type: "raw_text", text: "1" }]] },
        ],
      }),
    ]).toEqual([
      "**Usage** 1,234 GPU-h\n\nby queue: [queues](https://e.example/q)\n\n*as of* Mon\n\n![plot](https://e.example/plot.png)",
      "typed **here**",
      "plain & [e.example](https://e.example) 🎉",
      "# Weekly\n\nbody\n\n---\n\n<!-- table: nowrap -->\n| a | b |\n| --- | --- |\n| 1 |  |",
    ]);
  });
});
