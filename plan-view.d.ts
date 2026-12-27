import * as react from 'react';
import { ReactNode } from 'react';
import { k as RewriteContent, g as PlannedAction, B as Block, o as RewritePlan, n as RewriteOutcome, m as RewriteKind } from './rewrite-BQtTgeGy.js';

/**
 * A rewrite plan's messages in Slack's order: each thread's first message, then its replies oldest first, whatever
 * order the plan lists them in. `PlanView` lists every view this way, and draws its `thread` view from `planThreads`.
 */

/** One of a thread's other messages, drawn as context around the plan's (`PlanView`'s `context`). `channel`: default,
 *  the channel of the plan's messages in the same thread. */
interface ContextMessage extends RewriteContent {
    ts: string;
    thread_ts?: string | null;
    channel?: string;
    /** Its sender's name, for a message the app didn't post (default: its `sender.username`, else the app's). */
    name?: string;
}
type ThreadItem = {
    action: PlannedAction;
    context?: undefined;
} | {
    context: ContextMessage;
    action?: undefined;
};
/** A thread (`root`: its first message's ts), or a run of a channel's top-level messages with no replies (`root`:
 *  null), in Slack's order. */
interface PlanThread {
    channel: string;
    root: string | null;
    items: ThreadItem[];
}
/** Slack ts order; a non-ts (a `post`'s key: it has no ts until posted) after every ts, as Slack will place it. */
declare function tsCompare(a: string, b: string): number;
/** The plan's actions and context messages, grouped as Slack shows them. A context message the plan also has is left
 *  out (the plan's copy shows). A thread's posts follow its other messages, in the plan's order. */
declare function planThreads(actions: readonly PlannedAction[], context?: readonly ContextMessage[]): PlanThread[];
/** The plan's actions in Slack's order (`planThreads`, flattened). */
declare const slackOrder: (actions: readonly PlannedAction[]) => PlannedAction[];

/** Emoji name → a unicode character or an image URL (a workspace's custom emoji). */
type EmojiMap = Record<string, string>;
/** A few common Slack shortcodes; anything else shows as its `:code:` unless the app's `emoji` map has it. */
declare const COMMON_EMOJI: EmojiMap;
/** User id → the name a mention of them shows (`@Alex Doe`). A mention of a user it doesn't name shows the id. */
type UserNames = Record<string, string>;
/** The user names mentions draw with, from wherever the page gets them (the version viewer: `thrds.yml`'s
 * `user_names`). A context, not a prop, since every mention in every block reads it. */
declare const MentionNames: react.Context<UserNames>;
interface RenderOptions {
    emoji?: EmojiMap;
    users?: UserNames;
}
declare function Emoji({ name, emoji }: {
    name: string;
    emoji?: EmojiMap;
}): ReactNode;
/** One line of mrkdwn (no newlines) as inline nodes. */
declare function inline(text: string, opts?: RenderOptions): ReactNode[];
/** Wire mrkdwn as block-level nodes: ``` fences, `>` quotes, lines. */
declare function Mrkdwn({ text, emoji }: {
    text: string;
    emoji?: EmojiMap;
}): ReactNode;
declare function BlockView({ block, emoji }: {
    block: Block;
    emoji?: EmojiMap;
}): ReactNode;
/** The message as Slack would show it: its sender when the app overrides it, then its body (`SlackBody`). */
declare function SlackMessage({ content, emoji }: {
    content: RewriteContent;
    emoji?: EmojiMap;
}): ReactNode;

/**
 * `PlanView`'s `thread` view: a plan's messages as the threads they're in, drawn like Slack's thread pane (avatar,
 * name, the first message, the reply count, the replies), each changed message once with its change marked in place.
 * `mode` shows each thread as it is `now`, as `planned`, or `marked` (the default). Messages the plan doesn't change, and
 * those the filters leave out, are drawn plain and dimmed, as context; long runs of them collapse ("12 more replies").
 */

type ThreadMode = "marked" | "now" | "planned";
declare const THREAD_MODES: ThreadMode[];

/**
 * The version viewer's API (`slck versions`, Python's `thrds.versions` / `thrds.versions_view`): a session's
 * revisions, and semantic diffs between two of them (thread → message → block → word or table cell).
 */

/** A segment's change: unchanged, removed (only in A), or added (only in B). */
type Op = "eq" | "del" | "ins";
/** A thread's, message's, block's, row's or cell's change. */
type ItemOp = "same" | "edit" | "ins" | "del";
interface Style {
    bold?: boolean;
    italic?: boolean;
    strike?: boolean;
    code?: boolean;
}
/**
 * A `rich_text` inline element (text, link, emoji, user / channel / usergroup mention, broadcast) with its `op`.
 * `unicode` is a standard emoji's character; `prefix` marks a block's literal marker (`- `, `1. `, `## `).
 */
interface Seg {
    op: Op;
    type: string;
    text?: string;
    style?: Style;
    url?: string;
    name?: string;
    unicode?: string;
    prefix?: boolean;
    user_id?: string;
    channel_id?: string;
    usergroup_id?: string;
    range?: string;
}
interface TableCell {
    op: ItemOp;
    segs: Seg[];
}
interface TableRow {
    op: ItemOp;
    header: boolean;
    moved: boolean;
    cells: TableCell[];
}
interface TableDiff {
    cols: ItemOp[];
    aligns: (string | null)[];
    rows: TableRow[];
}
interface ImageRef {
    url: string;
    alt: string;
}
/** Prose (`para`, `item`, `heading`, `quote`) carries `segs`; `code` `lang` + `lines`; `table`; `image` `a` / `b`; `rule` `md`. */
/** An `item` block's nesting `level` is `[before, after]` when it changed. */
interface BlockDiff {
    op: ItemOp;
    kind: string;
    segs?: Seg[];
    /** On a removed or added prose block that pairs with a neighbor for word highlights: the inline diff between them. */
    words?: Seg[];
    /** The word ratio of an edited block's two sides, or of a removed/added pair with `words` (the engine's `scores`). */
    sim?: number;
    /** A removed block that moved to another message of the thread, by its index (`Differ.crossMoves`); its `words`,
     * when it changed on the way. */
    movedTo?: number;
    /** An added block that moved here from another message, by its index. */
    movedFrom?: number;
    level?: number | [number, number];
    lang?: string;
    lines?: {
        op: Op;
        text: string;
    }[];
    table?: TableDiff;
    a?: ImageRef | null;
    b?: ImageRef | null;
    md?: string;
}
/** `sender` is `[before, after]` when it changed. */
interface MessageDiff {
    op: ItemOp;
    sender: string | null | [string | null, string | null];
    icon: string | null;
    ids: string[];
    blocks: BlockDiff[];
}

/**
 * The diff thresholds the version viewer and `PlanView` offer, their choices and defaults. Kept apart from the engine
 * (`versions/diff.ts`, whose `DEFAULTS.pair` this matches) so `PlanView`'s main chunk can show them without it.
 */
/** An edited line whose old and new words are at least this similar draws as one line (`MergeAt`). */
declare const MERGE_DEFAULT = 0.7;
/** A removed line and an added one at least this similar get their changed words marked (the engine's `pair`). */
declare const PAIR_DEFAULT = 0.2;

/** A side's image URL: a hosted one as is, a session file through the server at that side's commit. */
type ImageSrc = (ref: ImageRef, which: "a" | "b") => string;

/**
 * One message's change, drawn from the versions engine's message diff (`Differ.messageDiff`): `slack`, each side as
 * Slack would show it, removals marked on the left and additions on the right; `compact`, one message with both marked
 * inline; `inline`, that message's body alone, for drawing inside a message's own chrome (`PlanView`'s thread).
 * `PlanView` (a bulk rewrite's review) and the version viewer's plan pane both draw an action with it, so the two draw
 * a change alike.
 */

type DiffView = "slack" | "compact" | "inline";
interface ActionDiffProps {
    diff: MessageDiff;
    view: DiffView;
    /** The message's label in its head (`[n]`, a ts). */
    label: string;
    emoji?: EmojiMap;
    /** An image's URL; default: its own. */
    src?: ImageSrc;
}
declare function ActionDiff({ diff, view, label, emoji, src }: ActionDiffProps): ReactNode;

/** `PlanView`'s stylesheet: `tpv-` classes, colors as custom properties on `.tpv` (light, and dark via the OS or `data-theme`). */
declare const PLAN_VIEW_CSS = "\n.tpv {\n  --tpv-bg: #ffffff;\n  --tpv-fg: #1d1c1d;\n  --tpv-muted: #616061;\n  --tpv-border: #dddddd;\n  --tpv-panel: #f8f8f8;\n  --tpv-accent: #1264a3;\n  --tpv-add-bg: #e6f4ea;\n  --tpv-add-fg: #116329;\n  --tpv-del-bg: #fdecea;\n  --tpv-del-fg: #a40e26;\n  --tpv-edit: #1264a3;\n  --tpv-repost: #8a4baf;\n  --tpv-post: #2b7a3d;\n  --tpv-delete: #a33b12;\n  --tpv-noop: #8d8d8d;\n  --tpv-skip: #b07d00;\n  --tpv-blocked: #c22a3a;\n  --tpv-code-bg: #f2f2f2;\n  background: var(--tpv-bg);\n  color: var(--tpv-fg);\n  font: 15px/1.46 -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif;\n}\n@media (prefers-color-scheme: dark) {\n  :root:not([data-theme=\"light\"]) .tpv {\n    --tpv-bg: #1a1d21;\n    --tpv-fg: #d1d2d3;\n    --tpv-muted: #9a9b9d;\n    --tpv-border: #3b3e43;\n    --tpv-panel: #222529;\n    --tpv-accent: #4fa3e3;\n    --tpv-add-bg: #12301d;\n    --tpv-add-fg: #7ad497;\n    --tpv-del-bg: #3a1519;\n    --tpv-del-fg: #f08b97;\n    --tpv-edit: #4fa3e3;\n    --tpv-repost: #c08ae0;\n    --tpv-post: #6cc985;\n    --tpv-delete: #ee8a5c;\n    --tpv-noop: #8d8d8d;\n    --tpv-skip: #e0b23c;\n    --tpv-blocked: #f0707d;\n    --tpv-code-bg: #2c2f33;\n  }\n}\n:root[data-theme=\"dark\"] .tpv {\n  --tpv-bg: #1a1d21;\n  --tpv-fg: #d1d2d3;\n  --tpv-muted: #9a9b9d;\n  --tpv-border: #3b3e43;\n  --tpv-panel: #222529;\n  --tpv-accent: #4fa3e3;\n  --tpv-add-bg: #12301d;\n  --tpv-add-fg: #7ad497;\n  --tpv-del-bg: #3a1519;\n  --tpv-del-fg: #f08b97;\n  --tpv-edit: #4fa3e3;\n  --tpv-repost: #c08ae0;\n  --tpv-post: #6cc985;\n  --tpv-delete: #ee8a5c;\n  --tpv-noop: #8d8d8d;\n  --tpv-skip: #e0b23c;\n  --tpv-blocked: #f0707d;\n  --tpv-code-bg: #2c2f33;\n}\n.tpv * { box-sizing: border-box; }\n.tpv button { font: inherit; color: inherit; }\n.tpv-toolbar, .tpv-applybar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }\n.tpv-kinds { display: flex; flex-wrap: wrap; gap: 6px; }\n.tpv-chip { border: 1px solid var(--tpv-border); background: var(--tpv-panel); border-radius: 999px; padding: 2px 10px; cursor: pointer; opacity: 0.55; }\n.tpv-chip[aria-pressed=\"true\"] { opacity: 1; border-color: currentColor; }\n.tpv-count { color: var(--tpv-muted); font-variant-numeric: tabular-nums; }\n.tpv-search { flex: 1 1 200px; min-width: 0; padding: 5px 10px; border: 1px solid var(--tpv-border); border-radius: 6px; background: var(--tpv-bg); color: var(--tpv-fg); font: inherit; }\n.tpv-applybar { padding: 8px 10px; border: 1px solid var(--tpv-border); border-radius: 8px; background: var(--tpv-panel); position: sticky; top: 0; z-index: 1; }\n.tpv-spacer { flex: 1; }\n.tpv-btn { border: 1px solid var(--tpv-border); background: var(--tpv-bg); border-radius: 6px; padding: 4px 12px; cursor: pointer; }\n.tpv-btn:disabled { opacity: 0.5; cursor: default; }\n.tpv-primary { background: var(--tpv-accent); border-color: var(--tpv-accent); color: #ffffff !important; }\n.tpv-link { border: none; background: none; padding: 0 2px; color: var(--tpv-accent) !important; cursor: pointer; }\n.tpv-link[aria-pressed=\"true\"] { font-weight: 600; text-decoration: underline; }\n.tpv-link:disabled { opacity: 0.5; cursor: default; }\n.tpv-confirm { display: inline-flex; gap: 8px; align-items: center; flex-wrap: wrap; }\n.tpv-error { color: var(--tpv-del-fg); background: var(--tpv-del-bg); border-radius: 6px; padding: 6px 10px; margin-bottom: 12px; }\n.tpv-empty { color: var(--tpv-muted); padding: 24px 0; text-align: center; }\n.tpv-actions-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }\n.tpv-action { border: 1px solid var(--tpv-border); border-radius: 8px; padding: 10px 12px; min-width: 0; }\n.tpv-action-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 8px; }\n.tpv-badge { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.03em; padding: 1px 8px; border-radius: 4px; border: 1px solid currentColor; }\n.tpv-kind-edit { color: var(--tpv-edit); }\n.tpv-kind-repost { color: var(--tpv-repost); }\n.tpv-kind-post { color: var(--tpv-post); }\n.tpv-kind-delete { color: var(--tpv-delete); }\n.tpv-kind-noop { color: var(--tpv-noop); }\n.tpv-kind-skip { color: var(--tpv-skip); }\n.tpv-kind-blocked { color: var(--tpv-blocked); }\n.tpv-muted, .tpv-side-label { color: var(--tpv-muted); font-size: 13px; }\n.tpv-reason { color: var(--tpv-muted); font-style: italic; }\n.tpv-status { font-size: 13px; padding: 1px 8px; border-radius: 4px; background: var(--tpv-panel); border: 1px solid var(--tpv-border); }\n.tpv-status-done, .tpv-status-already, .tpv-status-receipt { color: var(--tpv-add-fg); background: var(--tpv-add-bg); }\n.tpv-status-stale, .tpv-status-gone, .tpv-status-failed, .tpv-status-undeleted { color: var(--tpv-del-fg); background: var(--tpv-del-bg); }\n.tpv-views { display: inline-flex; gap: 4px; }\n.tpv-threshold { font-size: 13px; color: var(--tpv-muted); }\n.tpv-threshold select:disabled { opacity: 0.5; }\n.tpv-sender-change { font-size: 13px; margin-bottom: 8px; color: var(--tpv-repost); }\n.tpv-sides { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px; }\n.tpv-struck { opacity: 0.6; text-decoration: line-through; }\n.tpv-summary { font-weight: 600; }\n.tpv-side, .tpv-single { min-width: 0; background: var(--tpv-panel); border-radius: 6px; padding: 8px 10px; }\n.tpv-diff { margin: 0; padding: 8px 10px; background: var(--tpv-panel); border-radius: 6px; overflow-x: auto; font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; }\n.tpv-add { display: block; background: var(--tpv-add-bg); color: var(--tpv-add-fg); }\n.tpv-del { display: block; background: var(--tpv-del-bg); color: var(--tpv-del-fg); }\n.tpv-message { overflow-wrap: anywhere; }\n.tpv-sender { display: flex; gap: 6px; align-items: center; margin-bottom: 2px; }\n.tpv-avatar { width: 20px; height: 20px; border-radius: 4px; }\n.tpv-mrkdwn pre, .tpv-message pre { white-space: pre-wrap; background: var(--tpv-code-bg); border: 1px solid var(--tpv-border); border-radius: 4px; padding: 6px 8px; margin: 4px 0; font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; }\n.tpv-message code { background: var(--tpv-code-bg); border: 1px solid var(--tpv-border); border-radius: 3px; padding: 0 3px; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--tpv-del-fg); }\n.tpv-message pre code { border: none; padding: 0; color: inherit; }\n.tpv-message a { color: var(--tpv-accent); }\n.tpv-message blockquote { margin: 2px 0; padding-left: 10px; border-left: 4px solid var(--tpv-border); }\n.tpv-message ul, .tpv-message ol { margin: 2px 0; padding-left: 22px; }\n.tpv-line { display: block; min-height: 1.46em; }\n.tpv-pre-wrap { display: block; white-space: pre-wrap; }\n.tpv-mention { color: var(--tpv-accent); background: color-mix(in srgb, var(--tpv-accent) 12%, transparent); border-radius: 3px; padding: 0 2px; }\n.tpv-emoji { font-size: 1.15em; }\nimg.tpv-emoji { width: 1.3em; height: 1.3em; vertical-align: -0.3em; }\n.tpv-emoji-code { font-size: 12px; color: var(--tpv-muted); background: var(--tpv-code-bg); border-radius: 3px; padding: 0 3px; }\n.tpv-header { font-weight: 700; font-size: 18px; margin: 2px 0; }\n.tpv-section { display: flex; gap: 10px; align-items: flex-start; margin: 2px 0; }\n.tpv-table { border-collapse: collapse; margin: 4px 0; font-size: 14px; }\n.tpv-table td { border: 1px solid var(--tpv-border); padding: 3px 8px; vertical-align: top; }\n.tpv-section-body { flex: 1; min-width: 0; }\n.tpv-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 12px; margin-top: 4px; }\n.tpv-context { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 12px; color: var(--tpv-muted); margin: 2px 0; }\n.tpv-context .tpv-image { width: 16px; height: 16px; }\n.tpv-divider { border: none; border-top: 1px solid var(--tpv-border); margin: 6px 0; }\n.tpv-image { max-width: 100%; max-height: 240px; border-radius: 4px; }\n.tpv-section .tpv-image { width: 72px; height: 72px; object-fit: cover; }\n.tpv-actions { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0; }\n.tpv-button { border: 1px solid var(--tpv-border); border-radius: 4px; padding: 1px 10px; font-size: 13px; font-weight: 600; }\n.tpv-files { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }\n.tpv-file { font-size: 13px; color: var(--tpv-muted); border: 1px solid var(--tpv-border); border-radius: 4px; padding: 0 6px; }\n.tpv-unknown { color: var(--tpv-muted); font-size: 13px; }\n/* A message diff (the versions engine's, drawn by render.tsx): shared with the version viewer, which adds its own. */\n.tvv-badge { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.03em; padding: 0 6px; border-radius: 4px; border: 1px solid currentColor; }\n.tvv-op-badge-edit { color: var(--tpv-edit); }\n.tvv-op-badge-ins { color: var(--tpv-add-fg); }\n.tvv-op-badge-del { color: var(--tpv-del-fg); }\n.tvv-op-badge-same, .tvv-op-badge-moved { color: var(--tpv-repost); }\n.tvv-message { padding: 6px 0; border-bottom: 1px solid color-mix(in srgb, var(--tpv-border) 60%, transparent); white-space: normal; }\n.tvv-message:last-child { border-bottom: none; }\n.tvv-msg-head { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 13px; margin-bottom: 2px; }\n.tvv-msg-label { color: var(--tpv-muted); font-size: 12px; }\n.tvv-msg-del > .tvv-block { opacity: 0.7; }\n.tvv-history-btn { margin-left: auto; font-size: 12px; }\n.tvv-block { white-space: pre-wrap; margin: 2px 0; min-width: 0; }\n.tvv-heading, .tvv-rule { color: var(--tpv-fg); }\n.tvv-item { display: flex; }\n.tvv-marker { flex: none; min-width: 1.4em; padding-right: 0.3em; text-align: right; }\n.tvv-marker > * + * { margin-left: 0.2em; }\n.tvv-item-body { min-width: 0; }\n.tvv-block[data-change=\"true\"] { scroll-margin-top: 80px; }\nins.tvv-ins { text-decoration: none; background: var(--tpv-add-bg); color: var(--tpv-add-fg); border-radius: 2px; }\ndel.tvv-del { background: var(--tpv-del-bg); color: var(--tpv-del-fg); border-radius: 2px; }\n.tvv-split del.tvv-del { text-decoration: none; }\n.tvv-op-ins:not(.tvv-message) { box-shadow: -3px 0 0 var(--tpv-add-fg); padding-left: 6px; }\n.tvv-op-del:not(.tvv-message) { box-shadow: -3px 0 0 var(--tpv-del-fg); padding-left: 6px; }\n.tvv-op-edit:not(.tvv-message) { box-shadow: -3px 0 0 var(--tpv-edit); padding-left: 6px; }\n.tvv-moved-note { font-size: 12px; color: var(--tpv-repost); margin: 2px 0; }\n.tvv-moved-note[data-change=\"true\"] { scroll-margin-top: 80px; }\n.tvv-moved:not(.tvv-message) { box-shadow: -3px 0 0 var(--tpv-repost); padding-left: 6px; }\n.tvv-stacked { border-radius: 3px; }\n.tvv-stacked-del { background: var(--tpv-del-bg); }\n.tvv-stacked-ins { background: var(--tpv-add-bg); }\n.tvv-stacked del.tvv-del, .tvv-stacked ins.tvv-ins { color: inherit; text-decoration: none; }\n.tvv-stacked del.tvv-del { background: color-mix(in srgb, var(--tpv-del-fg) 28%, var(--tpv-del-bg)); }\n.tvv-stacked ins.tvv-ins { background: color-mix(in srgb, var(--tpv-add-fg) 28%, var(--tpv-add-bg)); }\npre.tvv-code { white-space: pre-wrap; background: var(--tpv-code-bg); border: 1px solid var(--tpv-border); border-radius: 4px; padding: 6px 8px; font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; }\n.tvv-code-ins { display: block; background: var(--tpv-add-bg); color: var(--tpv-add-fg); }\n.tvv-code-del { display: block; background: var(--tpv-del-bg); color: var(--tpv-del-fg); }\n.tvv-table { border-collapse: collapse; margin: 4px 0; font-size: 14px; }\n.tvv-table th, .tvv-table td { border: 1px solid var(--tpv-border); padding: 3px 8px; vertical-align: top; white-space: pre-wrap; }\n.tvv-table th { background: var(--tpv-panel); }\n.tvv-row-ins td, .tvv-row-ins th, .tvv-col-ins { background: var(--tpv-add-bg); }\n.tvv-row-del td, .tvv-row-del th, .tvv-col-del { background: var(--tpv-del-bg); }\n.tvv-cell-edit { outline: 2px solid color-mix(in srgb, var(--tpv-edit) 50%, transparent); outline-offset: -2px; }\n.tvv-images { display: flex; flex-wrap: wrap; gap: 8px; }\n.tvv-img-del { outline: 3px solid var(--tpv-del-fg); opacity: 0.6; }\n.tvv-img-ins { outline: 3px solid var(--tpv-add-fg); }\n.tvv-split-empty { background: repeating-linear-gradient(45deg, transparent, transparent 6px, color-mix(in srgb, var(--tpv-border) 40%, transparent) 6px, color-mix(in srgb, var(--tpv-border) 40%, transparent) 7px); }\n.tvv-tip { font-size: 12px; padding: 4px 8px; border-radius: 6px; background: var(--tpv-fg); color: var(--tpv-bg); max-width: 480px; overflow-wrap: anywhere; z-index: 10; }\n.tvv-tip code { color: inherit; background: none; border: none; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }\n.tvv-error-note { color: var(--tpv-del-fg); }\n.tvx-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 14px; }\n.tvv-sides del.tvv-del { text-decoration: none; }\n/* Slack's thread pane: Lato 15px, 36px rounded-square avatars, a \"N replies\" rule, its light and dark themes. */\n.tpv { --tvs-bg: #ffffff; --tvs-fg: #1d1c1d; --tvs-muted: #616061; --tvs-border: #e2e2e2; --tvs-link: #1264a3; --tvs-hover: #f8f8f8; --tvs-code-fg: #e01e5a; --tvs-code-bg: rgba(29, 28, 29, 0.04); --tvs-code-border: rgba(29, 28, 29, 0.13); --tvs-quote: #dddddd; --tvs-mention-bg: rgba(29, 155, 209, 0.1); --tvs-mention-fg: #1264a3; }\n@media (prefers-color-scheme: dark) {\n  :root:not([data-theme=\"light\"]) .tpv { --tvs-bg: #1a1d21; --tvs-fg: #d1d2d3; --tvs-muted: #ababad; --tvs-border: #35373b; --tvs-link: #1d9bd1; --tvs-hover: #222529; --tvs-code-fg: #e8912d; --tvs-code-bg: rgba(232, 232, 232, 0.04); --tvs-code-border: rgba(232, 232, 232, 0.13); --tvs-quote: #545454; --tvs-mention-bg: rgba(29, 155, 209, 0.1); --tvs-mention-fg: #1d9bd1; }\n}\n:root[data-theme=\"dark\"] .tpv { --tvs-bg: #1a1d21; --tvs-fg: #d1d2d3; --tvs-muted: #ababad; --tvs-border: #35373b; --tvs-link: #1d9bd1; --tvs-hover: #222529; --tvs-code-fg: #e8912d; --tvs-code-bg: rgba(232, 232, 232, 0.04); --tvs-code-border: rgba(232, 232, 232, 0.13); --tvs-quote: #545454; --tvs-mention-bg: rgba(29, 155, 209, 0.1); --tvs-mention-fg: #1d9bd1; }\n.tvs-pane { font-family: Lato, \"Slack-Lato\", \"Helvetica Neue\", Helvetica, \"Segoe UI\", Arial, sans-serif; font-size: 15px; line-height: 1.46668; background: var(--tvs-bg); color: var(--tvs-fg); max-width: 720px; margin: 10px auto; border: 1px solid var(--tvs-border); border-radius: 8px; overflow: hidden; }\n.tvs-head { display: flex; align-items: baseline; gap: 8px; padding: 12px 16px; border-bottom: 1px solid var(--tvs-border); }\n.tvs-title { font-size: 18px; font-weight: 900; }\n.tvs-channel { font-size: 13px; color: var(--tvs-muted); }\n.tvs-body { padding: 8px 0 12px; }\n.tvs-msg { display: grid; grid-template-columns: 36px minmax(0, 1fr); column-gap: 8px; padding: 8px 20px; }\n.tvs-msg:hover { background: var(--tvs-hover); }\n.tvs-grouped { padding-top: 1px; padding-bottom: 1px; }\n.tvs-gutter { min-width: 0; }\n.tvs-avatar { display: inline-flex; width: 36px; height: 36px; border-radius: 6px; object-fit: cover; align-items: center; justify-content: center; }\n.tvs-avatar-initial { color: #ffffff; font-weight: 900; font-size: 18px; }\n.tvs-avatar-emoji { font-size: 24px; background: var(--tvs-hover); }\n.tvs-avatar-emoji img.tpv-emoji { width: 28px; height: 28px; }\n.tvs-gutter-time { display: none; text-align: right; font-size: 11px; line-height: 22px; white-space: nowrap; }\n.tvs-msg:hover .tvs-gutter-time { display: block; }\n.tvs-index { font-size: 11px; color: var(--tvs-muted); font-variant-numeric: tabular-nums; }\n.tvs-gutter .tvs-index { display: block; text-align: right; line-height: 22px; }\n.tvs-msg:hover .tvs-gutter .tvs-index:has(+ .tvs-gutter-time) { display: none; }\n.tvs-meta { display: flex; align-items: baseline; gap: 6px; line-height: 1.38; }\n.tvs-name { font-weight: 900; }\n.tvs-time { font-size: 12px; color: var(--tvs-muted); }\n.tvs-content { min-width: 0; }\n.tvs-text { overflow-wrap: anywhere; }\n.tvs-text a { color: var(--tvs-link); text-decoration: none; }\n.tvs-text a:hover { text-decoration: underline; }\n.tvs-text code { color: var(--tvs-code-fg); background: var(--tvs-code-bg); border: 1px solid var(--tvs-code-border); border-radius: 3px; padding: 2px 3px 1px; font: 12px Monaco, Menlo, Consolas, \"Courier New\", monospace; }\n.tvs-text pre { background: var(--tvs-code-bg); border: 1px solid var(--tvs-code-border); border-radius: 4px; padding: 8px; margin: 4px 0; font: 12px/1.5 Monaco, Menlo, Consolas, \"Courier New\", monospace; white-space: pre-wrap; }\n.tvs-text pre code { border: none; background: none; padding: 0; color: inherit; }\n.tvs-text blockquote { border-left: 4px solid var(--tvs-quote); margin: 4px 0; padding: 0 0 0 12px; }\n.tvs-text ul, .tvs-text ol { margin: 0; padding-left: 28px; }\n.tvs-text .tpv-mention { background: var(--tvs-mention-bg); color: var(--tvs-mention-fg); border-radius: 3px; padding: 0 2px; }\n.tvs-text table { border-collapse: collapse; margin: 4px 0; }\n.tvs-text th, .tvs-text td { border: 1px solid var(--tvs-border); padding: 4px 8px; text-align: left; }\n/* Reactions: the session's own (its reactions line), so each is 1 and drawn as Slack draws yours: blue. */\n.tvs-reactions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }\n.tvs-reaction { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 7px; border-radius: 12px; font-size: 12px; background: var(--tvs-mention-bg); border: 1px solid var(--tvs-link); color: var(--tvs-link); }\n.tvs-reaction img.tpv-emoji { width: 16px; height: 16px; }\n.tvs-reaction-count { font-weight: 700; }\n.tvs-divider { display: flex; align-items: center; gap: 12px; padding: 6px 20px; font-size: 13px; color: var(--tvs-muted); }\n.tvs-divider::after { content: \"\"; flex: 1; border-top: 1px solid var(--tvs-border); }\n/* The thread view: each thread a Slack pane; a planned message's kind on its left bar; context dimmed. */\n.tpv-threads { display: flex; flex-direction: column; gap: 12px; }\n.tpv-threads .tvs-pane { margin: 0; max-width: 760px; }\n.tpv-thread .tvs-meta { flex-wrap: wrap; }\n.tpv-thread .tvs-meta input[type=\"checkbox\"] { margin: 0; align-self: center; }\n.tpv-thread .tvs-meta .tpv-badge, .tpv-thread .tvs-meta .tpv-status, .tpv-thread .tvs-meta .tpv-reason { align-self: center; }\n.tpv-thread .tvs-msg[data-kind=\"edit\"] { box-shadow: inset 3px 0 0 var(--tpv-edit); }\n.tpv-thread .tvs-msg[data-kind=\"repost\"] { box-shadow: inset 3px 0 0 var(--tpv-repost); }\n.tpv-thread .tvs-msg[data-kind=\"post\"] { box-shadow: inset 3px 0 0 var(--tpv-post); }\n.tpv-thread .tvs-msg[data-kind=\"delete\"] { box-shadow: inset 3px 0 0 var(--tpv-delete); }\n.tpv-thread .tvs-msg[data-kind=\"skip\"] { box-shadow: inset 3px 0 0 var(--tpv-skip); }\n.tpv-thread .tvs-msg[data-kind=\"blocked\"] { box-shadow: inset 3px 0 0 var(--tpv-blocked); }\n.tpv-thread .tvs-msg[data-removed=\"true\"] .tvs-text { opacity: 0.6; text-decoration: line-through; text-decoration-color: var(--tpv-del-fg); }\n.tpv-thread .tvs-msg.tpv-context { opacity: 0.55; }\n.tpv-thread .tvs-text .tvv-block { margin: 0; }\n.tpv-more { display: block; padding: 2px 20px 2px 64px; font-size: 13px; text-align: left; }\n.tpv-was { margin-top: 4px; font-size: 13px; color: var(--tvs-muted); }\n.tpv-was > summary { cursor: pointer; }\n@media (max-width: 760px) {\n  .tvx-row { grid-template-columns: minmax(0, 1fr); }\n  .tpv-more { padding-left: 56px; }\n  .tvs-pane { border-radius: 0; border-left: none; border-right: none; margin: 0; max-width: none; }\n  .tvs-msg { padding: 8px 12px; }\n}\n";

/**
 * `PlanView`: review a bulk-rewrite plan (`@open-athena/thrds/plan-view`).
 *
 * Shows the plan's messages in Slack's order (each thread's first message, then its replies), with kind filters and a
 * text filter, in one of three views:
 * - `thread` (the default): each thread as Slack's thread pane draws it, every changed message once, with its change
 *   marked in place (or the thread as it is `now`, or as `planned`); unchanged and filtered-out messages, and the
 *   `context` the app passes, draw dimmed around them (`./thread.tsx`).
 * - `compact`: the actions alone, an `edit` or `repost` as one message with its change marked inline.
 * - `lines`: a line diff of each one's raw text.
 *
 * Changes are diffed as the version viewer diffs a message's versions, with its `merge` and `pair` thresholds; the
 * versions engine loads lazily. The writes you select go to `onApply` (and `onCheck`, a dry run), in `applyOrder`
 * (deletes last). An `atomic` plan is applied whole: no per-row selection. The app's backend runs the apply
 * (`rewriteHandler` in a Worker, or Python `thrds.rewrite.apply`), so the view works behind the app's own auth;
 * `postRewrite` posts a selection to it in batches. Outcomes passed back show on each message.
 */

/** How the plan shows. */
type PlanDiffView = "thread" | "compact" | "lines";
interface PlanViewProps {
    plan: RewritePlan;
    /** Outcomes by message ts, from the last check or apply. */
    outcomes?: Record<string, RewriteOutcome>;
    /** Apply the selected writes (in `applyOrder`). Without it, the view is read-only. */
    onApply?: (selected: PlannedAction[]) => void | Promise<void>;
    /** Dry-run the selected actions: each is checked against its message, nothing is written. */
    onCheck?: (selected: PlannedAction[]) => void | Promise<void>;
    /** The app's own rendering of a message (e.g. a card for one message kind); `undefined` falls back to Slack's. An
     * edit either side of which the app renders shows both sides its way, unmarked (`thread`: the planned side, the
     * other folded under "now"). */
    renderContent?: (content: RewriteContent, side: "old" | "new", action: PlannedAction) => ReactNode | undefined;
    /** A link to each message (e.g. its permalink). */
    messageHref?: (action: PlannedAction) => string | undefined;
    /** A channel's name (e.g. `#general`), shown in place of its ID (the `thread` view's heads); the ID shows on hover. */
    channelName?: (id: string) => string | undefined;
    /** Emoji names → unicode or image URLs (the workspace's custom emoji). */
    emoji?: EmojiMap;
    /** Kinds shown at first (default: all but `noop`). */
    initialKinds?: RewriteKind[];
    /** Leave out the bundled stylesheet (the app styles the `tpv-` classes itself). */
    unstyled?: boolean;
    /** The view at first (default `thread`). */
    initialView?: PlanDiffView;
    /** The `thread` view's mode at first (default `marked`). */
    initialMode?: ThreadMode;
    /** The threads' other messages, drawn around the plan's in the `thread` view, as context. */
    context?: ContextMessage[];
    /** The `merge` threshold at first (default `MERGE_DEFAULT`; `Infinity`: never). */
    initialMerge?: number;
    /** The `pair` threshold at first (default `PAIR_DEFAULT`). */
    initialPair?: number;
}
declare function PlanView({ plan, outcomes, onApply, onCheck, renderContent, messageHref, channelName, emoji, initialKinds, unstyled, initialView, initialMode, context, initialMerge, initialPair, }: PlanViewProps): ReactNode;
/** The text change as a line diff. */
declare function Diff({ from, to }: {
    from: string;
    to: string;
}): ReactNode;

export { ActionDiff, type ActionDiffProps, BlockView, COMMON_EMOJI, type ContextMessage, Diff, type DiffView, Emoji, type EmojiMap, MERGE_DEFAULT, MentionNames, Mrkdwn, PAIR_DEFAULT, PLAN_VIEW_CSS, type PlanDiffView, type PlanThread, PlanView, type PlanViewProps, type RenderOptions, SlackMessage, THREAD_MODES, type ThreadItem, type ThreadMode, type UserNames, inline, planThreads, slackOrder, tsCompare };
