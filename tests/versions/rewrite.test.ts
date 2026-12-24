import { describe, expect, it } from "vitest";
import type { PlannedAction, RewriteContent } from "../../src/rewrite";
import { rewriteDiff, rewriteMessage } from "../../src/versions/rewrite";
import { segsText } from "../../src/versions/text";

const sender = { username: null, icon_emoji: null, icon_url: null };
const content = (text: string, blocks: Record<string, unknown>[] | null = null): RewriteContent => ({ text, blocks, sender, files: [] });
const edit = (old: RewriteContent, now: RewriteContent): PlannedAction => ({ kind: "edit", channel: "C1", ts: "1.0", thread_ts: null, hash: "h", old, new: now, reason: null });
const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });
const context = (text: string) => ({ type: "context", elements: [{ type: "mrkdwn", text }] });

/** The diff as `[op, [block op, block kind, its Markdown with git's word-diff marks]]`. */
function marked(a: PlannedAction): [unknown, [unknown, unknown, string][]] {
  const d = rewriteDiff(a) as { op: string; blocks: { op: string; kind: string; segs: never[] }[] };
  return [d.op, d.blocks.map((b) => [b.op, b.kind, segsText(b.segs)])];
}

describe("a rewrite's edit, diffed by the versions engine", () => {
  const long = "Weekly usage: the cluster ran 1,234 GPU-hours across 56 jobs, up from last week, with most of it on the training queue.";

  it("marks a figure changed in a long line, in its line", () => {
    expect(marked(edit(content(long), content(long.replace("1,234", "1,345"))))).toEqual([
      "edit",
      [["edit", "para", "Weekly usage: the cluster ran 1,[-234 -]{+345 +}GPU-hours across 56 jobs, up from last week, with most of it on the training queue."]],
    ]);
  });

  it("reads a line split in two as the split", () => {
    const one = "Line one has some words here. Line two has more words there.";
    expect([
      marked(edit(content(one), content(one.replace(". ", ".\n")))),
      marked(edit(content(one), content(one.replace(". ", ".\n\n")))),
    ]).toEqual([
      ["edit", [["edit", "para", "Line one has some words here.[- -]{+\n+}Line two has more words there."]]],
      [
        "edit",
        [
          ["edit", "para", "Line one has some words here[-. Line two has more words there-]."],
          ["ins", "para", "{+Line two has more words there.+}"],
        ],
      ],
    ]);
  });

  it("marks a clause added to or cut from a line's end as the clause alone; a space alone, as a change", () => {
    const year = "Totals for the year";
    expect([
      marked(edit(content(year), content(`${year} so far`))),
      marked(edit(content(`${year} so far`), content(year))),
      marked(edit(content("Totals for the year: see <https://a.example/x|the report> for more"), content("Totals for the year: see<https://a.example/x|the report> for more"))),
    ]).toEqual([
      ["edit", [["edit", "para", "Totals for the year{+ so far+}"]]],
      ["edit", [["edit", "para", "Totals for the year[- so far-]"]]],
      ["edit", [["edit", "para", "Totals for the year: see[- -][the report](https://a.example/x) for more"]]],
    ]);
  });

  it("counts a link whose text is kept and whose URL moved", () => {
    expect(marked(edit(content("see <https://a.example/x|the report>"), content("see <https://a.example/y|the report>")))).toEqual([
      "edit",
      [["edit", "para", "see [-[the report](https://a.example/x)-]{+[the report](https://a.example/y)+}"]],
    ]);
  });

  it("doesn't count how Slack stores the same text: its escaping, its `rich_text` parse of a post", () => {
    const rich = {
      type: "rich_text",
      elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "Usage", style: { bold: true } }, { type: "text", text: " 1,234 GPU-h & more" }] }],
    };
    expect([
      marked(edit(content("R&amp;D spend &lt; budget"), content("R&D spend < budget"))),
      marked(edit(content("*Usage* 1,234 GPU-h &amp; more", [rich]), content("*Usage* 1,234 GPU-h & more"))),
    ]).toEqual([
      ["same", [["same", "para", "R&D spend < budget"]]],
      ["same", [["same", "para", "**Usage** 1,234 GPU-h & more"]]],
    ]);
  });

  it("diffs an app's blocks, footer included, not its fallback `text`", () => {
    const old = content("fallback", [section("*Usage* 1,234 GPU-h · <https://e.example/a|report>"), context("as of Mon")]);
    const now = content("fallback", [section("*Usage* 1,345 GPU-h · <https://e.example/a|report>"), context("as of Tue")]);
    expect(marked(edit(old, now))).toEqual([
      "edit",
      [
        ["edit", "para", "**Usage** 1,[-234 -]{+345 +}GPU-h · [report](https://e.example/a)"],
        ["edit", "para", "as of [-Mon-]{+Tue+}"],
      ],
    ]);
  });

  it("draws Slack's own emoji names and a workspace's custom ones from the view's emoji map; code keeps them as text", () => {
    expect([
      marked(edit(content(":large_green_circle: ok"), content(":white_check_mark: ok"))),
      rewriteMessage(content("`:claude:` and :claude: :large_green_circle:")).blocks.map((b) => b.els),
    ]).toEqual([
      ["edit", [["edit", "para", "[-:large_green_circle: -]{+✅ +}ok"]]],
      [
        [
          { type: "text", text: ":claude:", style: { code: true } },
          { type: "text", text: " and " },
          { type: "emoji", name: "claude" },
          { type: "text", text: " " },
          { type: "emoji", name: "large_green_circle" },
        ],
      ],
    ]);
  });
});
