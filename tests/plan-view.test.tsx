import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Diff, Mrkdwn, PlanView, SlackMessage, BlockView, type PlanViewProps } from "../src/plan-view/index";
import RewriteDiff from "../src/plan-view/rewrite-diff";
import type { PlannedAction, RewriteContent, RewritePlan, RewriteSender } from "../src/rewrite";

const noSender: RewriteSender = { username: null, icon_url: null, icon_emoji: null };
const content = (text: string, extra: Partial<RewriteContent> = {}): RewriteContent => ({ text, blocks: null, sender: noSender, files: [], ...extra });
const html = (node: React.ReactNode) => renderToStaticMarkup(<>{node}</>);

describe("Slack rendering", () => {
  it("names a usergroup mention by its label, else as a group: the doc keeps only its id, which reads as noise", () => {
    const rich = (usergroup_id: string) => ({ type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "usergroup", usergroup_id }] }] });
    expect([
      html(<Mrkdwn text={"<!subteam^S0ABC123>"} />),
      html(<Mrkdwn text={"<!subteam^S0ABC123|@leads>"} />),
      html(<BlockView block={rich("S0ABC123")} />),
    ]).toEqual([
      '<div class="tpv-mrkdwn"><span><span class="tpv-line"><span class="tpv-mention">@group</span></span></span></div>',
      '<div class="tpv-mrkdwn"><span><span class="tpv-line"><span class="tpv-mention">@leads</span></span></span></div>',
      '<div class="tpv-mrkdwn"><span class="tpv-pre-wrap"><span class="tpv-mention">@group</span></span></div>',
    ]);
  });

  it("draws a custom emoji whose file is a path on this server (the local viewer's `/api/blob/…`) as an image", () => {
    const emoji = { local: "/api/blob/abc1234/emoji-local.png", hosted: "https://x.dev/emoji-hosted.png", check: "✅" };
    expect(html(<Mrkdwn text={"text/:local:/ :hosted: :check:"} emoji={emoji} />)).toBe(
      '<link rel="preload" as="image" href="/api/blob/abc1234/emoji-local.png"/>' +
        '<link rel="preload" as="image" href="https://x.dev/emoji-hosted.png"/>' +
        '<div class="tpv-mrkdwn"><span><span class="tpv-line">text/' +
        '<img class="tpv-emoji" src="/api/blob/abc1234/emoji-local.png" alt=":local:" title=":local:"/>/ ' +
        '<img class="tpv-emoji" src="https://x.dev/emoji-hosted.png" alt=":hosted:" title=":hosted:"/> ' +
        '<span class="tpv-emoji" title=":check:">✅</span></span></span></div>',
    );
  });

  it("renders mrkdwn inline styles, links, mentions and emoji", () => {
    expect(html(<Mrkdwn text={"*bold* _it_ ~gone~ `a<b` :white_check_mark: :custom: <https://x.dev/?a=1&amp;b=2|site> <@U1> <!here> a &amp; b"} />)).toBe(
      '<div class="tpv-mrkdwn"><span><span class="tpv-line"><b>bold</b> <i>it</i> <s>gone</s> <code>a&lt;b</code> ' +
        '<span class="tpv-emoji" title=":white_check_mark:">✅</span> <span class="tpv-emoji-code">:custom:</span> ' +
        '<a href="https://x.dev/?a=1&amp;b=2" target="_blank" rel="noreferrer">site</a> <span class="tpv-mention">@U1</span> ' +
        '<span class="tpv-mention">@here</span> a &amp; b</span></span></div>',
    );
  });

  it("renders fences and quotes", () => {
    expect(html(<Mrkdwn text={"intro\n&gt; quoted\n```\ncode *not bold*\n```"} />)).toBe(
      '<div class="tpv-mrkdwn"><span><span class="tpv-line">intro</span></span><blockquote><span class="tpv-line">quoted</span></blockquote>' +
        '<span><span class="tpv-line"></span></span><pre>code *not bold*\n</pre></div>',
    );
  });

  it("uses the app's emoji map, including image URLs", () => {
    expect(html(<Mrkdwn text=":party: :x:" emoji={{ party: "https://e.dev/party.png", x: "✖" }} />)).toBe(
      '<link rel="preload" as="image" href="https://e.dev/party.png"/>' +
        '<div class="tpv-mrkdwn"><span><span class="tpv-line"><img class="tpv-emoji" src="https://e.dev/party.png" alt=":party:" title=":party:"/> ' +
        '<span class="tpv-emoji" title=":x:">✖</span></span></span></div>',
    );
  });

  it("renders blocks over text, and rich_text elements", () => {
    const blocks = [
      { type: "header", text: { type: "plain_text", text: "Fleet" } },
      { type: "section", text: { type: "mrkdwn", text: "*3* hosts" }, fields: [{ type: "plain_text", text: "a" }] },
      { type: "divider" },
      { type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "emoji", name: "fire" }, { type: "text", text: " hot", style: { bold: true } }] }] },
      { type: "mystery" },
    ];
    expect(html(<SlackMessage content={content("fallback", { blocks, files: ["F1"] })} />)).toBe(
      '<div class="tpv-message"><div class="tpv-header">Fleet</div>' +
        '<div class="tpv-section"><div class="tpv-section-body"><div class="tpv-mrkdwn"><span><span class="tpv-line"><b>3</b> hosts</span></span></div>' +
        '<div class="tpv-fields"><span>a</span></div></div></div>' +
        '<hr class="tpv-divider"/>' +
        '<div class="tpv-mrkdwn"><span class="tpv-pre-wrap"><span class="tpv-emoji" title=":fire:">🔥</span><b> hot</b></span></div>' +
        '<div class="tpv-unknown">[mystery block]</div>' +
        '<div class="tpv-files"><span class="tpv-file">📎 F1</span></div></div>',
    );
  });

  it("renders nested rich_text lists as Slack does: siblings indented by depth, bullets by depth, ordered from offset", () => {
    const item = (t: string) => ({ type: "rich_text_section", elements: [{ type: "text", text: t }] });
    const elements = [
      { type: "rich_text_list", style: "bullet", elements: [item("a")] },
      { type: "rich_text_list", style: "bullet", indent: 1, elements: [item("b")] },
      { type: "rich_text_list", style: "ordered", indent: 2, offset: 2, elements: [item("c")] },
    ];
    expect(html(<BlockView block={{ type: "rich_text", elements }} />)).toBe(
      '<div class="tpv-mrkdwn"><ul><li>a</li></ul>' +
        '<ul style="margin-left:1.5em;list-style-type:circle"><li>b</li></ul>' +
        '<ol start="3" style="margin-left:3em"><li>c</li></ol></div>',
    );
  });

  it("shows a slack_file image without a URL as its id", () => {
    expect(html(<BlockView block={{ type: "image", slack_file: { id: "F9" }, alt_text: "chart" }} />)).toBe('<span class="tpv-file">🖼 F9</span>');
  });
});

describe("PlanView", () => {
  const action = (ts: string, kind: PlannedAction["kind"], old: RewriteContent, next: RewriteContent | null, reason: string | null = null): PlannedAction => ({
    kind,
    channel: "C1",
    ts,
    thread_ts: kind === "skip" ? "1.0" : null,
    hash: `h${ts}`,
    old,
    new: next,
    reason,
  });
  const plan: RewritePlan = {
    thrds_rewrite_plan: 1,
    actions: [
      action("1.0", "edit", content(":large_green_circle: ok"), content(":white_check_mark: ok")),
      action("2.0", "noop", content("same"), content("same")),
      action("3.0", "skip", content("x"), null, "not a digest"),
      action("4.0", "repost", content("card"), content("card", { sender: { username: "Digest", icon_url: null, icon_emoji: ":bar_chart:" } })),
    ],
  };

  const rows = (markup: string) => [...markup.matchAll(/<li class="tpv-action tpv-action-(\w+)">/g)].map((m) => m[1]);

  it("lists all but noops by default, with counts and selection for writes", () => {
    const markup = html(<PlanView plan={plan} unstyled onApply={() => {}} />);
    expect(rows(markup)).toEqual(["edit", "skip", "repost"]);
    expect([...markup.matchAll(/tpv-kind-(\w+)" aria-pressed="(\w+)">\1 <span class="tpv-count">(\d+)/g)].map((m) => [m[1], m[2], m[3]])).toEqual([
      ["edit", "true", "1"],
      ["repost", "true", "1"],
      ["noop", "false", "1"],
      ["skip", "true", "1"],
      ["blocked", "true", "0"],
    ]);
    expect([...markup.matchAll(/aria-label="Select ([\d.]+)"/g)].map((m) => m[1])).toEqual(["1.0", "4.0"]);
    expect(markup.match(/<span>(\d+) of (\d+) selected<\/span>/)?.slice(1)).toEqual(["2", "2"]);
    expect(markup.match(/Sender: [^<]+ → [^<]+/g)).toEqual(["Sender: the app → &quot;Digest&quot; :bar_chart:"]);
  });

  it("is read-only without handlers, and shows outcomes", () => {
    const markup = html(<PlanView plan={plan} unstyled initialKinds={["edit"]} outcomes={{ "1.0": { ts: "1.0", kind: "edit", status: "stale", error: "changed since planning" } }} />);
    expect(rows(markup)).toEqual(["edit"]);
    expect(markup.includes('type="checkbox"')).toBe(false);
    expect(markup.match(/<span class="tpv-status tpv-status-stale" title="changed since planning">.*?<\/span>/)?.[0]).toBe(
      '<span class="tpv-status tpv-status-stale" title="changed since planning">stale: changed since planning</span>',
    );
  });

  it("uses the app's renderer when it returns one", () => {
    const markup = html(<PlanView plan={plan} unstyled initialKinds={["edit"]} renderContent={(c, side) => (side === "new" ? <em>{c.text}</em> : undefined)} />);
    expect(markup.match(/<div class="tpv-side-label">Planned<\/div>(.*?)<\/div><\/div>/)?.[1]).toBe("<em>:white_check_mark: ok</em>");
  });

  it("shows an edit by the view chosen, the engine's diff loading lazily, with the thresholds where they apply", async () => {
    const edits = (props: Partial<PlanViewProps> = {}) => html(<PlanView plan={plan} unstyled initialKinds={["edit"]} {...props} />);
    // The first render starts loading the engine (an earlier test's may have); once it's loaded, renders draw the diff.
    edits();
    await new Promise((r) => setTimeout(r, 0));
    /** The view pressed; each threshold, whether it applies, and its choice; the edit's body. */
    const drawn = (m: string) => [
      [...m.matchAll(/<button type="button" class="tpv-chip" aria-pressed="true">(\w+)<\/button>/g)].map((x) => x[1]),
      [...m.matchAll(/<label class="tpv-threshold">(\w+) ≥ <select( disabled="")?>.*?<option value="(\w+)" selected="">/g)].map((x) => [x[1], x[2] === undefined, x[3]]),
      /<li class="tpv-action tpv-action-edit"><div class="tpv-action-head">.*?<\/div>([\s\S]*)<\/li>/.exec(m)![1],
    ];
    const msg = (badge: string) =>
      `<div class="tpv-message tvv-message tvv-msg-edit" data-change="true"><div class="tvv-msg-head"><span class="tvv-msg-label"></span>${badge}</div>`;
    const before =
      '<div class="tvv-block tvv-para tvv-op-del tvv-stacked tvv-stacked-del" data-change="true">' +
      '<del class="tvv-del"><span class="tpv-emoji" title=":large_green_circle:">🟢</span></del><del class="tvv-del"> </del>ok</div>';
    const after = '<div class="tvv-block tvv-para tvv-op-ins tvv-stacked tvv-stacked-ins" data-change="true"><ins class="tvv-ins">✅ </ins>ok</div>';
    expect([edits(), edits({ initialView: "compact", initialMerge: Infinity, initialPair: 0.4 }), edits({ initialView: "lines" })].map(drawn)).toEqual([
      [["slack"], [["merge", false, "70"], ["pair", true, "20"]], `<div class="tvx-row tvv-sides">${msg("")}${before}</div>${msg("")}${after}</div></div>`],
      [["compact"], [["merge", true, "never"], ["pair", true, "40"]], `${msg('<span class="tvv-badge tvv-op-badge-edit">edited</span>')}${before}${after}</div>`],
      [
        ["lines"],
        [["merge", false, "70"], ["pair", false, "20"]],
        '<pre class="tpv-diff"><span class="tpv-del">-:large_green_circle: ok\n</span><span class="tpv-add">+:white_check_mark: ok\n</span></pre>',
      ],
    ]);
  });

  it("lists a change of files beside the diff", () => {
    const files: RewritePlan = { thrds_rewrite_plan: 1, actions: [action("1.0", "edit", content("plot", { files: ["F1"] }), content("plot", { files: ["F1", "F2"] }))] };
    expect(html(<PlanView plan={files} unstyled />).match(/<div class="tpv-sender-change">([^<]*)<\/div>/g)).toEqual(['<div class="tpv-sender-change">Files: F1 → F1, F2</div>']);
  });

  it("diffs text", () => {
    expect(html(<Diff from={"a\nb"} to={"a\nc"} />)).toBe(
      '<pre class="tpv-diff"><span> a\n</span><span class="tpv-del">-b\n</span><span class="tpv-add">+c\n</span></pre>',
    );
    expect(html(<Diff from="a" to="a" />)).toBe('<div class="tpv-muted tpv-diff-none">Text unchanged (blocks or sender change).</div>');
  });
});

describe("PlanView: posts and deletes", () => {
  const post = (ts: string, text: string): PlannedAction => ({ kind: "post", channel: "C1", ts, thread_ts: "1.0", hash: `h${ts}`, old: null, new: content(text), reason: null });
  const del = (ts: string, text: string): PlannedAction => ({ kind: "delete", channel: "C1", ts, thread_ts: "1.0", hash: `h${ts}`, old: content(text), new: null, reason: "replaced" });
  const plan: RewritePlan = {
    thrds_rewrite_plan: 1,
    delete_after_posts: true,
    actions: [del("1.1", "Nov 1"), del("1.2", "Nov 2"), post("wk-1", "Week 1")],
  };
  const rows = (markup: string) => [...markup.matchAll(/<li class="tpv-action tpv-action-(\w+)">/g)].map((m) => m[1]);
  const chips = (markup: string) => [...markup.matchAll(/tpv-kind-(\w+)" aria-pressed="\w+">\1 <span class="tpv-count">(\d+)/g)].map((m) => [m[1], m[2]]);

  it("shows a post's new message, a delete's old one struck, and the writes in the header", () => {
    const markup = html(<PlanView plan={plan} unstyled onApply={() => {}} />);
    expect(rows(markup)).toEqual(["delete", "delete", "post"]);
    expect(markup.match(/<span class="tpv-summary">([^<]+)<\/span>/)?.[1]).toBe("1 to post · 2 to delete");
    expect(chips(markup)).toEqual([["edit", "0"], ["repost", "0"], ["post", "1"], ["delete", "2"], ["noop", "0"], ["skip", "0"], ["blocked", "0"]]);
    expect([...markup.matchAll(/aria-label="Select ([\w.-]+)"/g)].map((m) => m[1])).toEqual(["1.1", "1.2", "wk-1"]);
    expect(markup.match(/<span>(\d+) of (\d+) selected<\/span>/)?.slice(1)).toEqual(["3", "3"]);
    expect([...markup.matchAll(/<div class="tpv-single( tpv-struck)?">(<div class="tpv-side-label">New<\/div>)?/g)].map((m) => [m[1] ?? "", m[2] ?? ""])).toEqual([
      [" tpv-struck", ""],
      [" tpv-struck", ""],
      ["", '<div class="tpv-side-label">New</div>'],
    ]);
    expect(markup.includes("Diffing…")).toBe(false);
  });

  it("applies an atomic plan whole, with no per-row selection", () => {
    const markup = html(<PlanView plan={{ ...plan, atomic: true }} unstyled onApply={() => {}} />);
    expect(markup.includes('type="checkbox"')).toBe(false);
    expect(markup.match(/<span>All (\d+): this plan applies as a whole<\/span>/)?.[1]).toBe("3");
    expect(markup.includes("Select shown")).toBe(false);
  });

  it("hides the post and delete filters for a plan without them", () => {
    const edits: RewritePlan = { thrds_rewrite_plan: 1, actions: [{ kind: "edit", channel: "C1", ts: "1.0", thread_ts: null, hash: "h", old: content("a"), new: content("b"), reason: null }] };
    const markup = html(<PlanView plan={edits} unstyled />);
    expect(chips(markup).map((c) => c[0])).toEqual(["edit", "repost", "noop", "skip", "blocked"]);
    expect(markup.match(/<span class="tpv-summary">([^<]+)<\/span>/)?.[1]).toBe("1 to edit");
  });
});

describe("a rewrite's edit, drawn (`RewriteDiff`, which `PlanView` loads lazily)", () => {
  const edit: PlannedAction = {
    kind: "edit",
    channel: "C1",
    ts: "1.0",
    thread_ts: null,
    hash: "h",
    old: content("Usage: 1,234 GPU-h on *gpu*"),
    new: content("Usage: 1,345 GPU-h on *gpu*"),
    reason: null,
  };
  const head = '<div class="tvv-msg-head"><span class="tvv-msg-label"></span>';

  it("`slack`: each side as Slack shows it, the removal marked on the left and the addition on the right", () => {
    expect(html(<RewriteDiff action={edit} view="slack" merge={0.7} pair={0.2} />)).toBe(
      '<div class="tvx-row tvv-sides">' +
        `<div class="tpv-message tvv-message tvv-msg-edit" data-change="true">${head}</div>` +
        '<div class="tvv-block tvv-para tvv-op-del tvv-stacked tvv-stacked-del" data-change="true">Usage: 1,<del class="tvv-del">234 </del>GPU-h on <b>gpu</b></div></div>' +
        `<div class="tpv-message tvv-message tvv-msg-edit" data-change="true">${head}</div>` +
        '<div class="tvv-block tvv-para tvv-op-ins tvv-stacked tvv-stacked-ins" data-change="true">Usage: 1,<ins class="tvv-ins">345 </ins>GPU-h on <b>gpu</b></div></div>' +
        "</div>",
    );
  });

  it("`compact`: one message, the change marked inline; old above new once `merge` is never", () => {
    expect([
      html(<RewriteDiff action={edit} view="compact" merge={0.7} pair={0.2} />),
      html(<RewriteDiff action={edit} view="compact" merge={Infinity} pair={0.2} />),
    ]).toEqual([
      `<div class="tpv-message tvv-message tvv-msg-edit" data-change="true">${head}<span class="tvv-badge tvv-op-badge-edit">edited</span></div>` +
        '<div class="tvv-block tvv-para tvv-op-edit" data-change="true">Usage: 1,<del class="tvv-del">234 </del><ins class="tvv-ins">345 </ins>GPU-h on <b>gpu</b></div></div>',
      `<div class="tpv-message tvv-message tvv-msg-edit" data-change="true">${head}<span class="tvv-badge tvv-op-badge-edit">edited</span></div>` +
        '<div class="tvv-block tvv-para tvv-op-del tvv-stacked tvv-stacked-del" data-change="true">Usage: 1,<del class="tvv-del">234 </del>GPU-h on <b>gpu</b></div>' +
        '<div class="tvv-block tvv-para tvv-op-ins tvv-stacked tvv-stacked-ins" data-change="true">Usage: 1,<ins class="tvv-ins">345 </ins>GPU-h on <b>gpu</b></div></div>',
    ]);
  });
});
