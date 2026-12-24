import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Diff, Mrkdwn, PlanView, SlackMessage, BlockView, tsCompare, type ContextMessage, type PlanViewProps } from "../src/plan-view/index";
import { tsTime } from "../src/plan-view/thread";
import RewriteDiff from "../src/plan-view/rewrite-diff";
import type { PlannedAction, RewriteContent, RewritePlan, RewriteSender } from "../src/rewrite";

const noSender: RewriteSender = { username: null, icon_url: null, icon_emoji: null };
const content = (text: string, extra: Partial<RewriteContent> = {}): RewriteContent => ({ text, blocks: null, sender: noSender, files: [], ...extra });
const html = (node: React.ReactNode) => renderToStaticMarkup(<>{node}</>);
const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/**
 * The thread view, read back: each pane's head (`# Thread C1`), reply count (`— 2 replies`) and collapsed run (`… 3
 * more replies`), and each message as `<bar>[ struck][ dim] <name>[ [kind]][ (sender or files change)]: <text>`, with
 * the diff's marks as `[-removed-]` and `{+added+}`, and its blocks on lines of their own.
 */
function thread(markup: string): string[] {
  const token = /<span class="tvs-title">(\w+)<\/span><span class="tvs-channel">([\s\S]*?)<\/span><\/div>|<div class="tvs-divider"><span>([^<]*)<\/span>|<button type="button" class="tpv-link tpv-more">([^<]*)<\/button>|<div class="tvs-msg( tpv-context)?" data-op="(\w+)"(?: data-kind="\w+")?( data-removed="true")?>/g;
  const found = [...markup.matchAll(token)];
  return found.map((m, i) => {
    if (m[1] !== undefined) return `# ${m[1]} ${unescape(m[2]!.replace(/<[^>]+>/g, ""))}`;
    if (m[3] !== undefined) return `— ${m[3]}`;
    if (m[4] !== undefined) return `… ${m[4]}`;
    const chunk = markup.slice(m.index! + m[0].length, found[i + 1]?.index ?? markup.length);
    const name = /<span class="tvs-name">([^<]*)<\/span>/.exec(chunk)![1];
    const kind = /<span class="tpv-badge tpv-kind-(\w+)">/.exec(chunk)?.[1];
    const notes = [...chunk.matchAll(/<div class="tpv-sender-change">([^<]*)<\/div>/g)].map((n) => unescape(n[1]!));
    const text = unescape(
      chunk
        .slice(chunk.indexOf('<div class="tvs-text">'))
        .replace(/<\/div><div class="tvv-block/g, "\n$&")
        .replace(/<del class="tvv-del">([\s\S]*?)<\/del>/g, "[-$1-]")
        .replace(/<ins class="tvv-ins">([\s\S]*?)<\/ins>/g, "{+$1+}")
        .replace(/<[^>]+>/g, ""),
    );
    const flags = [m[6], m[7] && "struck", m[5] && "dim"].filter(Boolean).join(" ");
    return `${flags} ${name}${kind ? ` [${kind}]` : ""}${notes.map((n) => ` (${n})`).join("")}: ${text}`;
  });
}

describe("Slack rendering", () => {
  it("shows a stray `<` as Slack does, as itself: a link starts right after its `<`", () => {
    expect(html(<Mrkdwn text={"R&D spend < budget, see <https://example.com/rd|the sheet>"} />)).toBe(
      '<div class="tpv-mrkdwn"><span><span class="tpv-line">R&amp;D spend &lt; budget, see <a href="https://example.com/rd" target="_blank" rel="noreferrer">the sheet</a></span></span></div>',
    );
  });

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
    const markup = html(<PlanView plan={plan} unstyled onApply={() => {}} initialView="compact" />);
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
    const markup = html(<PlanView plan={plan} unstyled initialView="compact" initialKinds={["edit"]} outcomes={{ "1.0": { ts: "1.0", kind: "edit", status: "stale", error: "changed since planning" } }} />);
    expect(rows(markup)).toEqual(["edit"]);
    expect(markup.includes('type="checkbox"')).toBe(false);
    expect(markup.match(/<span class="tpv-status tpv-status-stale" title="changed since planning">.*?<\/span>/)?.[0]).toBe(
      '<span class="tpv-status tpv-status-stale" title="changed since planning">stale: changed since planning</span>',
    );
  });

  it("uses the app's renderer when it returns one", () => {
    const markup = html(<PlanView plan={plan} unstyled initialView="compact" initialKinds={["edit"]} renderContent={(c, side) => (side === "new" ? <em>{c.text}</em> : undefined)} />);
    expect(markup.match(/<div class="tpv-side-label">Planned<\/div>(.*?)<\/div><\/div>/)?.[1]).toBe("<em>:white_check_mark: ok</em>");
  });

  it("shows an edit by the view chosen, the engine's diff loading lazily, with the thresholds where they apply", async () => {
    const edits = (props: Partial<PlanViewProps> = {}) => html(<PlanView plan={plan} unstyled initialKinds={["edit"]} {...props} />);
    // The first render starts loading the engine (an earlier test's may have); once it's loaded, renders draw the diff.
    edits({ initialView: "compact" });
    await new Promise((r) => setTimeout(r, 0));
    /** The view (and the thread's mode) pressed; each threshold, whether it applies, and its choice; the edit's body. */
    const drawn = (m: string) => [
      [...m.matchAll(/<button type="button" class="tpv-chip" aria-pressed="true">(\w+)<\/button>/g)].map((x) => x[1]),
      [...m.matchAll(/<label class="tpv-threshold">(\w+) ≥ <select( disabled="")?>.*?<option value="(\w+)" selected="">/g)].map((x) => [x[1], x[2] === undefined, x[3]]),
      /<li class="tpv-action tpv-action-edit"><div class="tpv-action-head">.*?<\/div>([\s\S]*)<\/li>/.exec(m)?.[1] ?? thread(m),
    ];
    const msg = (badge: string) =>
      `<div class="tpv-message tvv-message tvv-msg-edit" data-change="true"><div class="tvv-msg-head"><span class="tvv-msg-label"></span>${badge}</div>`;
    const before =
      '<div class="tvv-block tvv-para tvv-op-del tvv-stacked tvv-stacked-del" data-change="true">' +
      '<del class="tvv-del"><span class="tpv-emoji" title=":large_green_circle:">🟢</span></del><del class="tvv-del"> </del>ok</div>';
    const after = '<div class="tvv-block tvv-para tvv-op-ins tvv-stacked tvv-stacked-ins" data-change="true"><ins class="tvv-ins">✅ </ins>ok</div>';
    expect([
      edits(),
      edits({ initialMode: "now" }),
      edits({ initialView: "compact", initialMerge: Infinity, initialPair: 0.4 }),
      edits({ initialView: "lines" }),
    ].map(drawn)).toEqual([
      [["thread", "marked"], [["merge", true, "70"], ["pair", true, "20"]], ["# Thread C1", "edit App [edit]: [-🟢-][- -]ok\n{+✅ +}ok", "— 1 reply", "same dim App: x"]],
      [["thread", "now"], [["merge", false, "70"], ["pair", false, "20"]], ["# Thread C1", "edit App [edit]: 🟢 ok", "— 1 reply", "same dim App: x"]],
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
    expect(html(<PlanView plan={files} unstyled initialView="compact" />).match(/<div class="tpv-sender-change">([^<]*)<\/div>/g)).toEqual(['<div class="tpv-sender-change">Files: F1 → F1, F2</div>']);
  });

  it("diffs text", () => {
    expect(html(<Diff from={"a\nb"} to={"a\nc"} />)).toBe(
      '<pre class="tpv-diff"><span> a\n</span><span class="tpv-del">-b\n</span><span class="tpv-add">+c\n</span></pre>',
    );
    expect(html(<Diff from="a" to="a" />)).toBe('<div class="tpv-muted tpv-diff-none">Text unchanged (blocks or sender change).</div>');
  });
});

describe("PlanView: the thread view", () => {
  const act = (ts: string, kind: PlannedAction["kind"], old: RewriteContent | null, next: RewriteContent | null, extra: Partial<PlannedAction> = {}): PlannedAction => ({
    kind,
    channel: "C1",
    ts,
    thread_ts: "1.0",
    hash: `h${ts}`,
    old,
    new: next,
    reason: null,
    ...extra,
  });
  // Out of ts order: a thread (its first message a noop) with a delete, an edit and a post among its replies, and a
  // top-level message either side of it.
  const plan: RewritePlan = {
    thrds_rewrite_plan: 1,
    actions: [
      act("1.3", "edit", content("Usage: 1,234 GPU-h on *gpu*"), content("Usage: 1,345 GPU-h on *gpu*")),
      act("wk-1", "post", null, content("Week 1")),
      act("2.0", "edit", content("Totals for the year by queue"), content("Totals for the whole year by queue"), { thread_ts: null }),
      act("1.0", "noop", content("Digest"), content("Digest"), { thread_ts: null }),
      act("1.2", "delete", content("Nov 2"), null, { reason: "replaced" }),
      act("0.5", "skip", content("Top a"), null, { thread_ts: null, reason: "not ours" }),
      act("1.1", "noop", content("Nov 1"), content("Nov 1")),
    ],
  };
  const drawn = async (props: Partial<PlanViewProps> & Pick<PlanViewProps, "plan">) => {
    html(<PlanView unstyled {...props} />);
    await new Promise((r) => setTimeout(r, 0));
    return html(<PlanView unstyled {...props} />);
  };

  it("draws each thread as Slack lists it, every change marked in place, and the thread as it is now or as planned", async () => {
    const [marked, now, planned, compact] = await Promise.all([
      drawn({ plan }),
      drawn({ plan, initialMode: "now" }),
      drawn({ plan, initialMode: "planned" }),
      drawn({ plan, initialView: "compact" }),
    ]);
    expect([thread(marked), thread(now), thread(planned)]).toEqual([
      [
        "# Channel C1",
        "same App [skip]: Top a",
        "# Thread C1",
        "same dim App: Digest",
        "— 3 replies",
        "same dim App: Nov 1",
        "del struck App [delete]: Nov 2",
        "edit App [edit]: Usage: 1,[-234 -]{+345 +}GPU-h on gpu",
        "ins App [post]: Week 1",
        "# Channel C1",
        "edit App [edit]: Totals for the {+whole +}year by queue",
      ],
      [
        "# Channel C1",
        "same App [skip]: Top a",
        "# Thread C1",
        "same dim App: Digest",
        "— 3 replies",
        "same dim App: Nov 1",
        "del App [delete]: Nov 2",
        "edit App [edit]: Usage: 1,234 GPU-h on gpu",
        "# Channel C1",
        "edit App [edit]: Totals for the year by queue",
      ],
      [
        "# Channel C1",
        "same App [skip]: Top a",
        "# Thread C1",
        "same dim App: Digest",
        "— 3 replies",
        "same dim App: Nov 1",
        "edit App [edit]: Usage: 1,345 GPU-h on gpu",
        "ins App [post]: Week 1",
        "# Channel C1",
        "edit App [edit]: Totals for the whole year by queue",
      ],
    ]);
    // The other views list the actions in the same order.
    expect([...compact.matchAll(/<li class="tpv-action tpv-action-(\w+)"><div class="tpv-action-head">.*?<code>([^<]+)<\/code>/g)].map((m) => [m[1], m[2]])).toEqual([
      ["skip", "0.5"],
      ["delete", "1.2"],
      ["edit", "1.3"],
      ["post", "wk-1"],
      ["edit", "2.0"],
    ]);
  });

  it("draws what the filters leave out as context, and leaves out a thread they leave nothing of", async () => {
    expect(thread(await drawn({ plan, initialKinds: ["edit"] }))).toEqual([
      "# Thread C1",
      "same dim App: Digest",
      "— 3 replies",
      "same dim App: Nov 1",
      "del struck dim App: Nov 2",
      "edit App [edit]: Usage: 1,[-234 -]{+345 +}GPU-h on gpu",
      "ins dim App: Week 1",
      "# Channel C1",
      "edit App [edit]: Totals for the {+whole +}year by queue",
    ]);
  });

  it("draws the app's context around the plan's messages, collapsing a long unchanged run until it's opened", async () => {
    const ctx = (ts: string, text: string, extra: Partial<ContextMessage> = {}): ContextMessage => ({ ...content(text), ts, thread_ts: "1.0", ...extra });
    const one: RewritePlan = { thrds_rewrite_plan: 1, actions: [act("1.6", "edit", content("Six GPUs in use"), content("Six GPUs now in use"))] };
    const context = [
      ctx("1.7", "After", { name: "Alice" }),
      ctx("1.0", "Digest", { thread_ts: null }),
      ...["1.1", "1.2", "1.3", "1.4", "1.5"].map((ts) => ctx(ts, `Reply ${ts}`)),
      ctx("1.6", "An older copy of 1.6, which the plan's replaces"),
    ];
    expect(thread(await drawn({ plan: one, context }))).toEqual([
      "# Thread C1",
      "same dim App: Digest",
      "— 7 replies",
      "same dim App: Reply 1.1",
      "… 3 more replies",
      "same dim App: Reply 1.5",
      "edit App [edit]: Six GPUs {+now +}in use",
      "same dim Alice: After",
    ]);
  });

  it("names each channel the app can name, and says when the message a thread replies to isn't drawn", async () => {
    const root = "1766390400.000100";
    const plan: RewritePlan = {
      thrds_rewrite_plan: 1,
      actions: [
        act("1766390700.000100", "edit", content("Six GPUs in use"), content("Six GPUs now in use"), { thread_ts: root }),
        act("1766394000.000100", "edit", content("Totals for the year by queue"), content("Totals for the year by queue so far"), { channel: "C2", thread_ts: null }),
      ],
    };
    const markup = await drawn({ plan, channelName: (id) => (id === "C1" ? "#usage" : undefined) });
    expect(thread(markup)).toEqual([
      `# Thread #usage · replies to a message from ${tsTime(root)}`,
      "edit App [edit]: Six GPUs {+now +}in use",
      "# Channel C2",
      "edit App [edit]: Totals for the year by queue{+ so far+}",
    ]);
    // The name and the time each show their ID on hover.
    expect([...markup.matchAll(/<span class="tvs-channel">(.*?)<\/span><\/div>/g)].map((m) => unescape(m[1]!))).toEqual([
      `<span>#usage</span> · replies to a message from <span>${tsTime(root)}</span>`,
      "C2",
    ]);
  });

  it("marks a change of sender or files on the message, and shows its selection and outcome", async () => {
    const digest: RewriteSender = { username: "Digest", icon_url: null, icon_emoji: ":bar_chart:" };
    const repost: RewritePlan = {
      thrds_rewrite_plan: 1,
      actions: [act("4.0", "repost", content("card", { files: ["F1"] }), content("card", { sender: digest, files: ["F1", "F2"] }), { thread_ts: null })],
    };
    const markup = await drawn({ plan: repost, onApply: () => {}, outcomes: { "4.0": { ts: "4.0", kind: "repost", status: "done", new_ts: "9.0" } } });
    expect([
      thread(markup),
      [...markup.matchAll(/aria-label="Select ([\w.-]+)"/g)].map((m) => m[1]),
      markup.match(/<span class="tpv-status tpv-status-done">[^<]*<\/span>/)?.[0],
      markup.match(/<div class="tvs-gutter">(.*?)<\/div>/)?.[1],
    ]).toEqual([
      ["# Channel C1", 'edit Digest [repost] (sender: the app → "Digest" :bar_chart:) (files: F1 → F1, F2): card'],
      ["4.0"],
      '<span class="tpv-status tpv-status-done">done → 9.0</span>',
      '<span class="tvs-avatar tvs-avatar-emoji"><span class="tpv-emoji" title=":bar_chart:">📊</span></span>',
    ]);
  });

  it("draws an edit the app renders its way: the planned side, with the message as it is now folded under it", async () => {
    const markup = await drawn({ plan, initialKinds: ["edit"], renderContent: (c, side) => (c.text.startsWith("Totals") ? <em>{`${side}: ${c.text}`}</em> : undefined) });
    expect(markup.match(/<div class="tvs-text"><em>.*?<\/div>/)?.[0]).toBe(
      '<div class="tvs-text"><em>new: Totals for the whole year by queue</em><details class="tpv-was"><summary>now</summary><em>old: Totals for the year by queue</em></details></div>',
    );
  });
});

describe("Slack order", () => {
  it("orders ts as decimals, a post's key (no ts yet) after them all", () => {
    expect([["1.10", "post-a", "1.9", "0.999999", "1.000010"].sort(tsCompare), tsTime("post-a")]).toEqual([["0.999999", "1.000010", "1.10", "1.9", "post-a"], "new"]);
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
    const markup = html(<PlanView plan={plan} unstyled onApply={() => {}} initialView="compact" />);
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
