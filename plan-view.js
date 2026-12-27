import {
  ActionDiff,
  Avatar,
  BlockView,
  COMMON_EMOJI,
  Emoji,
  MERGES,
  MERGE_DEFAULT,
  MERGE_TIP,
  MentionNames,
  Mrkdwn,
  PAIRS,
  PAIR_DEFAULT,
  PAIR_TIP,
  SlackBody,
  SlackMessage,
  Tip,
  inline,
  mergeAt,
  pct
} from "./chunk-RDRNN3LW.js";
import {
  REWRITE_KINDS,
  applyOrder,
  describeSender,
  lineDiff,
  planCounts,
  senderChanged,
  writes,
  writesSummary
} from "./chunk-N3MJNLMH.js";

// src/plan-view/index.tsx
import { Suspense as Suspense2, useMemo, useState as useState2 } from "react";

// src/plan-view/lazy-diff.ts
import { lazy } from "react";
var RewriteDiff = lazy(() => import("./rewrite-diff-G5AV4Y5L.js"));

// src/plan-view/order.ts
var TS = /^(\d+)\.(\d+)$/;
function tsCompare(a, b) {
  const x = TS.exec(a);
  const y = TS.exec(b);
  if (x === null || y === null) return (x === null ? 1 : 0) - (y === null ? 1 : 0);
  return Number(x[1]) - Number(y[1]) || Number(x[2].padEnd(6, "0")) - Number(y[2].padEnd(6, "0"));
}
var tsOf = (i) => (i.action ?? i.context).ts;
var threadOf = (i) => i.action ? i.action.thread_ts : i.context.thread_ts ?? null;
function planThreads(actions, context = []) {
  const channelOfRoot = /* @__PURE__ */ new Map();
  for (const a of actions) channelOfRoot.set(a.thread_ts ?? a.ts, a.channel);
  const planned = new Set(actions.map((a) => a.ts));
  const items = [
    ...actions.map((action) => ({ action, channel: action.channel })),
    ...context.filter((c) => !planned.has(c.ts)).map((c) => ({ context: c, channel: c.channel ?? channelOfRoot.get(c.thread_ts ?? c.ts) ?? actions[0]?.channel ?? "" }))
  ];
  const units = /* @__PURE__ */ new Map();
  for (const it of items) {
    const root = threadOf(it) ?? tsOf(it);
    const k = `${it.channel}\0${root}`;
    const u = units.get(k) ?? units.set(k, { channel: it.channel, root, items: [] }).get(k);
    u.items.push(it.action ? { action: it.action } : { context: it.context });
  }
  const sorted = [...units.values()].sort((u, v) => tsCompare(u.root, v.root) || u.channel.localeCompare(v.channel));
  const out = [];
  for (const u of sorted) {
    u.items.sort((i, j) => Number(threadOf(i) !== null) - Number(threadOf(j) !== null) || tsCompare(tsOf(i), tsOf(j)));
    const replies = u.items.some((i) => threadOf(i) !== null);
    const prev = out[out.length - 1];
    if (!replies && prev !== void 0 && prev.root === null && prev.channel === u.channel) prev.items.push(...u.items);
    else out.push({ channel: u.channel, root: replies ? u.root : null, items: u.items });
  }
  return out;
}
var slackOrder = (actions) => planThreads(actions).flatMap((t) => t.items.flatMap((i) => i.action ? [i.action] : []));

// src/plan-view/style.ts
var PLAN_VIEW_CSS = `
.tpv {
  --tpv-bg: #ffffff;
  --tpv-fg: #1d1c1d;
  --tpv-muted: #616061;
  --tpv-border: #dddddd;
  --tpv-panel: #f8f8f8;
  --tpv-accent: #1264a3;
  --tpv-add-bg: #e6f4ea;
  --tpv-add-fg: #116329;
  --tpv-del-bg: #fdecea;
  --tpv-del-fg: #a40e26;
  --tpv-edit: #1264a3;
  --tpv-repost: #8a4baf;
  --tpv-post: #2b7a3d;
  --tpv-delete: #a33b12;
  --tpv-noop: #8d8d8d;
  --tpv-skip: #b07d00;
  --tpv-blocked: #c22a3a;
  --tpv-code-bg: #f2f2f2;
  background: var(--tpv-bg);
  color: var(--tpv-fg);
  font: 15px/1.46 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .tpv {
    --tpv-bg: #1a1d21;
    --tpv-fg: #d1d2d3;
    --tpv-muted: #9a9b9d;
    --tpv-border: #3b3e43;
    --tpv-panel: #222529;
    --tpv-accent: #4fa3e3;
    --tpv-add-bg: #12301d;
    --tpv-add-fg: #7ad497;
    --tpv-del-bg: #3a1519;
    --tpv-del-fg: #f08b97;
    --tpv-edit: #4fa3e3;
    --tpv-repost: #c08ae0;
    --tpv-post: #6cc985;
    --tpv-delete: #ee8a5c;
    --tpv-noop: #8d8d8d;
    --tpv-skip: #e0b23c;
    --tpv-blocked: #f0707d;
    --tpv-code-bg: #2c2f33;
  }
}
:root[data-theme="dark"] .tpv {
  --tpv-bg: #1a1d21;
  --tpv-fg: #d1d2d3;
  --tpv-muted: #9a9b9d;
  --tpv-border: #3b3e43;
  --tpv-panel: #222529;
  --tpv-accent: #4fa3e3;
  --tpv-add-bg: #12301d;
  --tpv-add-fg: #7ad497;
  --tpv-del-bg: #3a1519;
  --tpv-del-fg: #f08b97;
  --tpv-edit: #4fa3e3;
  --tpv-repost: #c08ae0;
  --tpv-post: #6cc985;
  --tpv-delete: #ee8a5c;
  --tpv-noop: #8d8d8d;
  --tpv-skip: #e0b23c;
  --tpv-blocked: #f0707d;
  --tpv-code-bg: #2c2f33;
}
.tpv * { box-sizing: border-box; }
.tpv button { font: inherit; color: inherit; }
.tpv-toolbar, .tpv-applybar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }
.tpv-kinds { display: flex; flex-wrap: wrap; gap: 6px; }
.tpv-chip { border: 1px solid var(--tpv-border); background: var(--tpv-panel); border-radius: 999px; padding: 2px 10px; cursor: pointer; opacity: 0.55; }
.tpv-chip[aria-pressed="true"] { opacity: 1; border-color: currentColor; }
.tpv-count { color: var(--tpv-muted); font-variant-numeric: tabular-nums; }
.tpv-search { flex: 1 1 200px; min-width: 0; padding: 5px 10px; border: 1px solid var(--tpv-border); border-radius: 6px; background: var(--tpv-bg); color: var(--tpv-fg); font: inherit; }
.tpv-applybar { padding: 8px 10px; border: 1px solid var(--tpv-border); border-radius: 8px; background: var(--tpv-panel); position: sticky; top: 0; z-index: 1; }
.tpv-spacer { flex: 1; }
.tpv-btn { border: 1px solid var(--tpv-border); background: var(--tpv-bg); border-radius: 6px; padding: 4px 12px; cursor: pointer; }
.tpv-btn:disabled { opacity: 0.5; cursor: default; }
.tpv-primary { background: var(--tpv-accent); border-color: var(--tpv-accent); color: #ffffff !important; }
.tpv-link { border: none; background: none; padding: 0 2px; color: var(--tpv-accent) !important; cursor: pointer; }
.tpv-link[aria-pressed="true"] { font-weight: 600; text-decoration: underline; }
.tpv-link:disabled { opacity: 0.5; cursor: default; }
.tpv-confirm { display: inline-flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.tpv-error { color: var(--tpv-del-fg); background: var(--tpv-del-bg); border-radius: 6px; padding: 6px 10px; margin-bottom: 12px; }
.tpv-empty { color: var(--tpv-muted); padding: 24px 0; text-align: center; }
.tpv-actions-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
.tpv-action { border: 1px solid var(--tpv-border); border-radius: 8px; padding: 10px 12px; min-width: 0; }
.tpv-action-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 8px; }
.tpv-badge { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.03em; padding: 1px 8px; border-radius: 4px; border: 1px solid currentColor; }
.tpv-kind-edit { color: var(--tpv-edit); }
.tpv-kind-repost { color: var(--tpv-repost); }
.tpv-kind-post { color: var(--tpv-post); }
.tpv-kind-delete { color: var(--tpv-delete); }
.tpv-kind-noop { color: var(--tpv-noop); }
.tpv-kind-skip { color: var(--tpv-skip); }
.tpv-kind-blocked { color: var(--tpv-blocked); }
.tpv-muted, .tpv-side-label { color: var(--tpv-muted); font-size: 13px; }
.tpv-reason { color: var(--tpv-muted); font-style: italic; }
.tpv-status { font-size: 13px; padding: 1px 8px; border-radius: 4px; background: var(--tpv-panel); border: 1px solid var(--tpv-border); }
.tpv-status-done, .tpv-status-already, .tpv-status-receipt { color: var(--tpv-add-fg); background: var(--tpv-add-bg); }
.tpv-status-stale, .tpv-status-gone, .tpv-status-failed, .tpv-status-undeleted { color: var(--tpv-del-fg); background: var(--tpv-del-bg); }
.tpv-views { display: inline-flex; gap: 4px; }
.tpv-threshold { font-size: 13px; color: var(--tpv-muted); }
.tpv-threshold select:disabled { opacity: 0.5; }
.tpv-sender-change { font-size: 13px; margin-bottom: 8px; color: var(--tpv-repost); }
.tpv-sides { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px; }
.tpv-struck { opacity: 0.6; text-decoration: line-through; }
.tpv-summary { font-weight: 600; }
.tpv-side, .tpv-single { min-width: 0; background: var(--tpv-panel); border-radius: 6px; padding: 8px 10px; }
.tpv-diff { margin: 0; padding: 8px 10px; background: var(--tpv-panel); border-radius: 6px; overflow-x: auto; font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; }
.tpv-add { display: block; background: var(--tpv-add-bg); color: var(--tpv-add-fg); }
.tpv-del { display: block; background: var(--tpv-del-bg); color: var(--tpv-del-fg); }
.tpv-message { overflow-wrap: anywhere; }
.tpv-sender { display: flex; gap: 6px; align-items: center; margin-bottom: 2px; }
.tpv-avatar { width: 20px; height: 20px; border-radius: 4px; }
.tpv-mrkdwn pre, .tpv-message pre { white-space: pre-wrap; background: var(--tpv-code-bg); border: 1px solid var(--tpv-border); border-radius: 4px; padding: 6px 8px; margin: 4px 0; font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; }
.tpv-message code { background: var(--tpv-code-bg); border: 1px solid var(--tpv-border); border-radius: 3px; padding: 0 3px; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--tpv-del-fg); }
.tpv-message pre code { border: none; padding: 0; color: inherit; }
.tpv-message a { color: var(--tpv-accent); }
.tpv-message blockquote { margin: 2px 0; padding-left: 10px; border-left: 4px solid var(--tpv-border); }
.tpv-message ul, .tpv-message ol { margin: 2px 0; padding-left: 22px; }
.tpv-line { display: block; min-height: 1.46em; }
.tpv-pre-wrap { display: block; white-space: pre-wrap; }
.tpv-mention { color: var(--tpv-accent); background: color-mix(in srgb, var(--tpv-accent) 12%, transparent); border-radius: 3px; padding: 0 2px; }
.tpv-emoji { font-size: 1.15em; }
img.tpv-emoji { width: 1.3em; height: 1.3em; vertical-align: -0.3em; }
.tpv-emoji-code { font-size: 12px; color: var(--tpv-muted); background: var(--tpv-code-bg); border-radius: 3px; padding: 0 3px; }
.tpv-header { font-weight: 700; font-size: 18px; margin: 2px 0; }
.tpv-section { display: flex; gap: 10px; align-items: flex-start; margin: 2px 0; }
.tpv-table { border-collapse: collapse; margin: 4px 0; font-size: 14px; }
.tpv-table td { border: 1px solid var(--tpv-border); padding: 3px 8px; vertical-align: top; }
.tpv-section-body { flex: 1; min-width: 0; }
.tpv-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 12px; margin-top: 4px; }
.tpv-context { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 12px; color: var(--tpv-muted); margin: 2px 0; }
.tpv-context .tpv-image { width: 16px; height: 16px; }
.tpv-divider { border: none; border-top: 1px solid var(--tpv-border); margin: 6px 0; }
.tpv-image { max-width: 100%; max-height: 240px; border-radius: 4px; }
.tpv-section .tpv-image { width: 72px; height: 72px; object-fit: cover; }
.tpv-actions { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0; }
.tpv-button { border: 1px solid var(--tpv-border); border-radius: 4px; padding: 1px 10px; font-size: 13px; font-weight: 600; }
.tpv-files { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
.tpv-file { font-size: 13px; color: var(--tpv-muted); border: 1px solid var(--tpv-border); border-radius: 4px; padding: 0 6px; }
.tpv-unknown { color: var(--tpv-muted); font-size: 13px; }
/* A message diff (the versions engine's, drawn by render.tsx): shared with the version viewer, which adds its own. */
.tvv-badge { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.03em; padding: 0 6px; border-radius: 4px; border: 1px solid currentColor; }
.tvv-op-badge-edit { color: var(--tpv-edit); }
.tvv-op-badge-ins { color: var(--tpv-add-fg); }
.tvv-op-badge-del { color: var(--tpv-del-fg); }
.tvv-op-badge-same, .tvv-op-badge-moved { color: var(--tpv-repost); }
.tvv-message { padding: 6px 0; border-bottom: 1px solid color-mix(in srgb, var(--tpv-border) 60%, transparent); white-space: normal; }
.tvv-message:last-child { border-bottom: none; }
.tvv-msg-head { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 13px; margin-bottom: 2px; }
.tvv-msg-label { color: var(--tpv-muted); font-size: 12px; }
.tvv-msg-del > .tvv-block { opacity: 0.7; }
.tvv-history-btn { margin-left: auto; font-size: 12px; }
.tvv-block { white-space: pre-wrap; margin: 2px 0; min-width: 0; }
.tvv-heading, .tvv-rule { color: var(--tpv-fg); }
.tvv-item { display: flex; }
.tvv-marker { flex: none; min-width: 1.4em; padding-right: 0.3em; text-align: right; }
.tvv-marker > * + * { margin-left: 0.2em; }
.tvv-item-body { min-width: 0; }
.tvv-block[data-change="true"] { scroll-margin-top: 80px; }
ins.tvv-ins { text-decoration: none; background: var(--tpv-add-bg); color: var(--tpv-add-fg); border-radius: 2px; }
del.tvv-del { background: var(--tpv-del-bg); color: var(--tpv-del-fg); border-radius: 2px; }
.tvv-split del.tvv-del { text-decoration: none; }
.tvv-op-ins:not(.tvv-message) { box-shadow: -3px 0 0 var(--tpv-add-fg); padding-left: 6px; }
.tvv-op-del:not(.tvv-message) { box-shadow: -3px 0 0 var(--tpv-del-fg); padding-left: 6px; }
.tvv-op-edit:not(.tvv-message) { box-shadow: -3px 0 0 var(--tpv-edit); padding-left: 6px; }
.tvv-moved-note { font-size: 12px; color: var(--tpv-repost); margin: 2px 0; }
.tvv-moved-note[data-change="true"] { scroll-margin-top: 80px; }
.tvv-moved:not(.tvv-message) { box-shadow: -3px 0 0 var(--tpv-repost); padding-left: 6px; }
.tvv-stacked { border-radius: 3px; }
.tvv-stacked-del { background: var(--tpv-del-bg); }
.tvv-stacked-ins { background: var(--tpv-add-bg); }
.tvv-stacked del.tvv-del, .tvv-stacked ins.tvv-ins { color: inherit; text-decoration: none; }
.tvv-stacked del.tvv-del { background: color-mix(in srgb, var(--tpv-del-fg) 28%, var(--tpv-del-bg)); }
.tvv-stacked ins.tvv-ins { background: color-mix(in srgb, var(--tpv-add-fg) 28%, var(--tpv-add-bg)); }
pre.tvv-code { white-space: pre-wrap; background: var(--tpv-code-bg); border: 1px solid var(--tpv-border); border-radius: 4px; padding: 6px 8px; font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; }
.tvv-code-ins { display: block; background: var(--tpv-add-bg); color: var(--tpv-add-fg); }
.tvv-code-del { display: block; background: var(--tpv-del-bg); color: var(--tpv-del-fg); }
.tvv-table { border-collapse: collapse; margin: 4px 0; font-size: 14px; }
.tvv-table th, .tvv-table td { border: 1px solid var(--tpv-border); padding: 3px 8px; vertical-align: top; white-space: pre-wrap; }
.tvv-table th { background: var(--tpv-panel); }
.tvv-row-ins td, .tvv-row-ins th, .tvv-col-ins { background: var(--tpv-add-bg); }
.tvv-row-del td, .tvv-row-del th, .tvv-col-del { background: var(--tpv-del-bg); }
.tvv-cell-edit { outline: 2px solid color-mix(in srgb, var(--tpv-edit) 50%, transparent); outline-offset: -2px; }
.tvv-images { display: flex; flex-wrap: wrap; gap: 8px; }
.tvv-img-del { outline: 3px solid var(--tpv-del-fg); opacity: 0.6; }
.tvv-img-ins { outline: 3px solid var(--tpv-add-fg); }
.tvv-split-empty { background: repeating-linear-gradient(45deg, transparent, transparent 6px, color-mix(in srgb, var(--tpv-border) 40%, transparent) 6px, color-mix(in srgb, var(--tpv-border) 40%, transparent) 7px); }
.tvv-tip { font-size: 12px; padding: 4px 8px; border-radius: 6px; background: var(--tpv-fg); color: var(--tpv-bg); max-width: 480px; overflow-wrap: anywhere; z-index: 10; }
.tvv-tip code { color: inherit; background: none; border: none; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
.tvv-error-note { color: var(--tpv-del-fg); }
.tvx-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 14px; }
.tvv-sides del.tvv-del { text-decoration: none; }
/* Slack's thread pane: Lato 15px, 36px rounded-square avatars, a "N replies" rule, its light and dark themes. */
.tpv { --tvs-bg: #ffffff; --tvs-fg: #1d1c1d; --tvs-muted: #616061; --tvs-border: #e2e2e2; --tvs-link: #1264a3; --tvs-hover: #f8f8f8; --tvs-code-fg: #e01e5a; --tvs-code-bg: rgba(29, 28, 29, 0.04); --tvs-code-border: rgba(29, 28, 29, 0.13); --tvs-quote: #dddddd; --tvs-mention-bg: rgba(29, 155, 209, 0.1); --tvs-mention-fg: #1264a3; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .tpv { --tvs-bg: #1a1d21; --tvs-fg: #d1d2d3; --tvs-muted: #ababad; --tvs-border: #35373b; --tvs-link: #1d9bd1; --tvs-hover: #222529; --tvs-code-fg: #e8912d; --tvs-code-bg: rgba(232, 232, 232, 0.04); --tvs-code-border: rgba(232, 232, 232, 0.13); --tvs-quote: #545454; --tvs-mention-bg: rgba(29, 155, 209, 0.1); --tvs-mention-fg: #1d9bd1; }
}
:root[data-theme="dark"] .tpv { --tvs-bg: #1a1d21; --tvs-fg: #d1d2d3; --tvs-muted: #ababad; --tvs-border: #35373b; --tvs-link: #1d9bd1; --tvs-hover: #222529; --tvs-code-fg: #e8912d; --tvs-code-bg: rgba(232, 232, 232, 0.04); --tvs-code-border: rgba(232, 232, 232, 0.13); --tvs-quote: #545454; --tvs-mention-bg: rgba(29, 155, 209, 0.1); --tvs-mention-fg: #1d9bd1; }
.tvs-pane { font-family: Lato, "Slack-Lato", "Helvetica Neue", Helvetica, "Segoe UI", Arial, sans-serif; font-size: 15px; line-height: 1.46668; background: var(--tvs-bg); color: var(--tvs-fg); max-width: 720px; margin: 10px auto; border: 1px solid var(--tvs-border); border-radius: 8px; overflow: hidden; }
.tvs-head { display: flex; align-items: baseline; gap: 8px; padding: 12px 16px; border-bottom: 1px solid var(--tvs-border); }
.tvs-title { font-size: 18px; font-weight: 900; }
.tvs-channel { font-size: 13px; color: var(--tvs-muted); }
.tvs-body { padding: 8px 0 12px; }
.tvs-msg { display: grid; grid-template-columns: 36px minmax(0, 1fr); column-gap: 8px; padding: 8px 20px; }
.tvs-msg:hover { background: var(--tvs-hover); }
.tvs-grouped { padding-top: 1px; padding-bottom: 1px; }
.tvs-gutter { min-width: 0; }
.tvs-avatar { display: inline-flex; width: 36px; height: 36px; border-radius: 6px; object-fit: cover; align-items: center; justify-content: center; }
.tvs-avatar-initial { color: #ffffff; font-weight: 900; font-size: 18px; }
.tvs-avatar-emoji { font-size: 24px; background: var(--tvs-hover); }
.tvs-avatar-emoji img.tpv-emoji { width: 28px; height: 28px; }
.tvs-gutter-time { display: none; text-align: right; font-size: 11px; line-height: 22px; white-space: nowrap; }
.tvs-msg:hover .tvs-gutter-time { display: block; }
.tvs-index { font-size: 11px; color: var(--tvs-muted); font-variant-numeric: tabular-nums; }
.tvs-gutter .tvs-index { display: block; text-align: right; line-height: 22px; }
.tvs-msg:hover .tvs-gutter .tvs-index:has(+ .tvs-gutter-time) { display: none; }
.tvs-meta { display: flex; align-items: baseline; gap: 6px; line-height: 1.38; }
.tvs-name { font-weight: 900; }
.tvs-time { font-size: 12px; color: var(--tvs-muted); }
.tvs-content { min-width: 0; }
.tvs-text { overflow-wrap: anywhere; }
.tvs-text a { color: var(--tvs-link); text-decoration: none; }
.tvs-text a:hover { text-decoration: underline; }
.tvs-text code { color: var(--tvs-code-fg); background: var(--tvs-code-bg); border: 1px solid var(--tvs-code-border); border-radius: 3px; padding: 2px 3px 1px; font: 12px Monaco, Menlo, Consolas, "Courier New", monospace; }
.tvs-text pre { background: var(--tvs-code-bg); border: 1px solid var(--tvs-code-border); border-radius: 4px; padding: 8px; margin: 4px 0; font: 12px/1.5 Monaco, Menlo, Consolas, "Courier New", monospace; white-space: pre-wrap; }
.tvs-text pre code { border: none; background: none; padding: 0; color: inherit; }
.tvs-text blockquote { border-left: 4px solid var(--tvs-quote); margin: 4px 0; padding: 0 0 0 12px; }
.tvs-text ul, .tvs-text ol { margin: 0; padding-left: 28px; }
.tvs-text .tpv-mention { background: var(--tvs-mention-bg); color: var(--tvs-mention-fg); border-radius: 3px; padding: 0 2px; }
.tvs-text table { border-collapse: collapse; margin: 4px 0; }
.tvs-text th, .tvs-text td { border: 1px solid var(--tvs-border); padding: 4px 8px; text-align: left; }
/* Reactions: the session's own (its reactions line), so each is 1 and drawn as Slack draws yours: blue. */
.tvs-reactions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.tvs-reaction { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 7px; border-radius: 12px; font-size: 12px; background: var(--tvs-mention-bg); border: 1px solid var(--tvs-link); color: var(--tvs-link); }
.tvs-reaction img.tpv-emoji { width: 16px; height: 16px; }
.tvs-reaction-count { font-weight: 700; }
.tvs-divider { display: flex; align-items: center; gap: 12px; padding: 6px 20px; font-size: 13px; color: var(--tvs-muted); }
.tvs-divider::after { content: ""; flex: 1; border-top: 1px solid var(--tvs-border); }
/* The thread view: each thread a Slack pane; a planned message's kind on its left bar; context dimmed. */
.tpv-threads { display: flex; flex-direction: column; gap: 12px; }
.tpv-threads .tvs-pane { margin: 0; max-width: 760px; }
.tpv-thread .tvs-meta { flex-wrap: wrap; }
.tpv-thread .tvs-meta input[type="checkbox"] { margin: 0; align-self: center; }
.tpv-thread .tvs-meta .tpv-badge, .tpv-thread .tvs-meta .tpv-status, .tpv-thread .tvs-meta .tpv-reason { align-self: center; }
.tpv-thread .tvs-msg[data-kind="edit"] { box-shadow: inset 3px 0 0 var(--tpv-edit); }
.tpv-thread .tvs-msg[data-kind="repost"] { box-shadow: inset 3px 0 0 var(--tpv-repost); }
.tpv-thread .tvs-msg[data-kind="post"] { box-shadow: inset 3px 0 0 var(--tpv-post); }
.tpv-thread .tvs-msg[data-kind="delete"] { box-shadow: inset 3px 0 0 var(--tpv-delete); }
.tpv-thread .tvs-msg[data-kind="skip"] { box-shadow: inset 3px 0 0 var(--tpv-skip); }
.tpv-thread .tvs-msg[data-kind="blocked"] { box-shadow: inset 3px 0 0 var(--tpv-blocked); }
.tpv-thread .tvs-msg[data-removed="true"] .tvs-text { opacity: 0.6; text-decoration: line-through; text-decoration-color: var(--tpv-del-fg); }
.tpv-thread .tvs-msg.tpv-context { opacity: 0.55; }
.tpv-thread .tvs-text .tvv-block { margin: 0; }
.tpv-more { display: block; padding: 2px 20px 2px 64px; font-size: 13px; text-align: left; }
.tpv-was { margin-top: 4px; font-size: 13px; color: var(--tvs-muted); }
.tpv-was > summary { cursor: pointer; }
@media (max-width: 760px) {
  .tvx-row { grid-template-columns: minmax(0, 1fr); }
  .tpv-more { padding-left: 56px; }
  .tvs-pane { border-radius: 0; border-left: none; border-right: none; margin: 0; max-width: none; }
  .tvs-msg { padding: 8px 12px; }
}
`;

// src/plan-view/thread.tsx
import { Suspense, useState } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
var THREAD_MODES = ["marked", "now", "planned"];
var COLLAPSE_AT = 4;
function drawn(item, mode, focused) {
  const a = item.action;
  if (a === void 0) return { item, content: item.context, side: "old", op: "same", removed: false, focus: false };
  const focus = focused(a);
  const changes = a.kind === "edit" || a.kind === "repost";
  if (mode === "now") {
    if (a.old === null) return null;
    return { item, content: a.old, side: "old", op: changes ? "edit" : a.kind === "delete" ? "del" : "same", removed: false, focus };
  }
  if (a.kind === "delete") return mode === "planned" ? null : { item, content: a.old, side: "old", op: "del", removed: true, focus };
  if (a.kind === "post") return { item, content: a.new, side: "new", op: "ins", removed: false, focus };
  if (changes) return { item, content: a.new, side: "new", op: "edit", removed: false, focus };
  return { item, content: a.old ?? a.new, side: a.old === null ? "new" : "old", op: "same", removed: false, focus };
}
var TS2 = /^\d+(\.\d+)?$/;
function tsTime(ts) {
  if (!TS2.test(ts)) return "new";
  return new Date(Number(ts) * 1e3).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
var nameOf = (d) => d.content.sender.username ?? d.item.context?.name ?? "App";
var iconOf = (c) => c.sender.icon_url ?? c.sender.icon_emoji;
function PlanThreadView({ thread, mode, focused, state, emoji, merge, pair, renderContent, channelName }) {
  const [open, setOpen] = useState(() => /* @__PURE__ */ new Set());
  const all = thread.items.map((i) => drawn(i, mode, focused)).filter((d) => d !== null);
  const isOp = (d) => thread.root !== null && (d.item.action ?? d.item.context).ts === thread.root;
  const op = all[0] !== void 0 && isOp(all[0]) ? all[0] : void 0;
  const replies = thread.root === null ? all : op === void 0 ? all : all.slice(1);
  const count = replies.filter((d) => !d.removed).length;
  const shown = [];
  for (let i = 0; i < replies.length; ) {
    if (replies[i].focus) {
      shown.push(replies[i]);
      i++;
      continue;
    }
    let j = i;
    while (j < replies.length && !replies[j].focus) j++;
    if (j - i >= COLLAPSE_AT && !open.has(i)) shown.push(replies[i], { more: j - i - 2, at: i }, replies[j - 1]);
    else shown.push(...replies.slice(i, j));
    i = j;
  }
  const name = channelName?.(thread.channel);
  const message = (d, key) => /* @__PURE__ */ jsx(ThreadMessage, { d, mode, state, emoji, merge, pair, renderContent }, key);
  return /* @__PURE__ */ jsxs("div", { className: "tvs-pane tpv-thread", children: [
    /* @__PURE__ */ jsxs("div", { className: "tvs-head", children: [
      /* @__PURE__ */ jsx("span", { className: "tvs-title", children: thread.root === null ? "Channel" : "Thread" }),
      /* @__PURE__ */ jsxs("span", { className: "tvs-channel", children: [
        name === void 0 ? thread.channel : /* @__PURE__ */ jsx(Tip, { tip: thread.channel, children: name }),
        thread.root !== null && op === void 0 && /* @__PURE__ */ jsxs(Fragment, { children: [
          " \xB7 replies to a message from ",
          /* @__PURE__ */ jsx(Tip, { tip: thread.root, children: tsTime(thread.root) })
        ] })
      ] })
    ] }),
    /* @__PURE__ */ jsxs("div", { className: "tvs-body", children: [
      op !== void 0 && message(op, "op"),
      thread.root !== null && op !== void 0 && replies.length > 0 && /* @__PURE__ */ jsx("div", { className: "tvs-divider", children: /* @__PURE__ */ jsxs("span", { children: [
        count,
        " ",
        count === 1 ? "reply" : "replies"
      ] }) }),
      shown.map(
        (d, i) => "more" in d ? /* @__PURE__ */ jsxs("button", { type: "button", className: "tpv-link tpv-more", onClick: () => setOpen((s) => /* @__PURE__ */ new Set([...s, d.at])), children: [
          d.more,
          " more ",
          d.more === 1 ? "reply" : "replies"
        ] }, `more-${d.at}`) : message(d, i)
      )
    ] })
  ] });
}
function ThreadMessage({
  d,
  mode,
  state,
  emoji,
  merge,
  pair,
  renderContent
}) {
  const a = d.item.action;
  const ts = (a ?? d.item.context).ts;
  const s = a !== void 0 && d.focus ? state(a) : void 0;
  const name = nameOf(d);
  const time = s?.href === void 0 ? tsTime(ts) : /* @__PURE__ */ jsx("a", { href: s.href, target: "_blank", rel: "noreferrer", children: tsTime(ts) });
  const render = (c, side) => (a !== void 0 ? renderContent?.(c, side, a) : void 0) ?? /* @__PURE__ */ jsx(SlackBody, { content: c, emoji });
  const marked = mode === "marked" && a !== void 0 && a.old !== null && a.new !== null && writes(a);
  let body;
  if (marked && d.op === "edit") {
    const own = renderContent?.(a.old, "old", a) !== void 0 || renderContent?.(a.new, "new", a) !== void 0;
    body = own ? /* @__PURE__ */ jsxs(Fragment, { children: [
      render(a.new, "new"),
      /* @__PURE__ */ jsxs("details", { className: "tpv-was", children: [
        /* @__PURE__ */ jsx("summary", { children: "now" }),
        render(a.old, "old")
      ] })
    ] }) : /* @__PURE__ */ jsx(Suspense, { fallback: /* @__PURE__ */ jsx(SlackBody, { content: a.new, emoji }), children: /* @__PURE__ */ jsx(RewriteDiff, { action: a, view: "inline", merge, pair, emoji }) });
  } else body = render(d.content, d.side);
  return /* @__PURE__ */ jsxs(
    "div",
    {
      className: `tvs-msg${d.focus ? "" : " tpv-context"}`,
      "data-op": d.op,
      "data-kind": d.focus ? a?.kind : void 0,
      "data-removed": d.removed || void 0,
      children: [
        /* @__PURE__ */ jsx("div", { className: "tvs-gutter", children: /* @__PURE__ */ jsx(Avatar, { name, icon: iconOf(d.content), emoji }) }),
        /* @__PURE__ */ jsxs("div", { className: "tvs-content", children: [
          /* @__PURE__ */ jsxs("div", { className: "tvs-meta", children: [
            /* @__PURE__ */ jsx("span", { className: "tvs-name", children: name }),
            /* @__PURE__ */ jsx(Tip, { tip: ts, children: /* @__PURE__ */ jsx("span", { className: "tvs-time", children: time }) }),
            a !== void 0 && s !== void 0 && /* @__PURE__ */ jsxs(Fragment, { children: [
              s.selectable && /* @__PURE__ */ jsx("input", { type: "checkbox", checked: s.selected, onChange: s.onToggle, "aria-label": `Select ${a.ts}` }),
              /* @__PURE__ */ jsx("span", { className: `tpv-badge tpv-kind-${a.kind}`, children: a.kind }),
              a.reason !== null && /* @__PURE__ */ jsx("span", { className: "tpv-reason", children: a.reason }),
              s.outcome !== void 0 && /* @__PURE__ */ jsxs("span", { className: `tpv-status tpv-status-${s.outcome.status}`, children: [
                s.outcome.status,
                s.outcome.new_ts !== void 0 ? ` \u2192 ${s.outcome.new_ts}` : "",
                s.outcome.error !== void 0 ? `: ${s.outcome.error}` : ""
              ] })
            ] })
          ] }),
          marked && senderChanged(a) && /* @__PURE__ */ jsxs("div", { className: "tpv-sender-change", children: [
            "sender: ",
            describeSender(a.old.sender),
            " \u2192 ",
            describeSender(a.new.sender)
          ] }),
          marked && !sameFiles(a.old, a.new) && /* @__PURE__ */ jsxs("div", { className: "tpv-sender-change", children: [
            "files: ",
            a.old.files.join(", ") || "none",
            " \u2192 ",
            a.new.files.join(", ") || "none"
          ] }),
          /* @__PURE__ */ jsx("div", { className: "tvs-text", children: body })
        ] })
      ]
    }
  );
}
var sameFiles = (a, b) => a.files.length === b.files.length && a.files.every((f, i) => f === b.files[i]);

// src/plan-view/index.tsx
import { Fragment as Fragment2, jsx as jsx2, jsxs as jsxs2 } from "react/jsx-runtime";
var VIEWS = ["thread", "compact", "lines"];
var DEFAULT_KINDS = ["edit", "repost", "post", "delete", "skip", "blocked"];
var OPTIONAL_KINDS = /* @__PURE__ */ new Set(["post", "delete"]);
function matches(a, query) {
  if (query === "") return true;
  const q = query.toLowerCase();
  return [a.ts, a.thread_ts ?? "", a.reason ?? "", a.old?.text ?? "", a.new?.text ?? ""].some((s) => s.toLowerCase().includes(q));
}
function PlanView({
  plan,
  outcomes = {},
  onApply,
  onCheck,
  renderContent,
  messageHref,
  channelName,
  emoji,
  initialKinds = DEFAULT_KINDS,
  unstyled = false,
  initialView = "thread",
  initialMode = "marked",
  context,
  initialMerge = MERGE_DEFAULT,
  initialPair = PAIR_DEFAULT
}) {
  const counts = useMemo(() => plan.counts ?? planCounts(plan), [plan]);
  const [kinds, setKinds] = useState2(() => new Set(initialKinds));
  const [query, setQuery] = useState2("");
  const [selected, setSelected] = useState2(() => new Set(plan.actions.filter(writes).map((a) => a.ts)));
  const [confirming, setConfirming] = useState2(false);
  const [busy, setBusy] = useState2(null);
  const [error, setError] = useState2(null);
  const [view, setView] = useState2(initialView);
  const [mode, setMode] = useState2(initialMode);
  const [merge, setMerge] = useState2(pct(initialMerge));
  const [pair, setPair] = useState2(pct(initialPair));
  const atomic = plan.atomic === true;
  const ordered = useMemo(() => slackOrder(plan.actions), [plan]);
  const threads = useMemo(() => planThreads(plan.actions, context), [plan, context]);
  const focused = (a) => kinds.has(a.kind) && matches(a, query);
  const shown = ordered.filter(focused);
  const shownThreads = threads.filter((t) => t.items.some((i) => i.action !== void 0 && focused(i.action)));
  const diffs = view === "compact" || view === "thread" && mode === "marked";
  const shownWrites = shown.filter(writes);
  const allWrites = plan.actions.filter(writes);
  const chosen = applyOrder(atomic ? allWrites : allWrites.filter((a) => selected.has(a.ts)));
  const chosenDeletes = chosen.filter((a) => a.kind === "delete").length;
  const interactive = onApply !== void 0 || onCheck !== void 0;
  const summary = writesSummary(counts);
  const toggleKind = (k) => setKinds((prev) => {
    const next = new Set(prev);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    return next;
  });
  const toggle = (ts) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(ts)) next.delete(ts);
    else next.add(ts);
    return next;
  });
  const setAllShown = (on) => setSelected((prev) => {
    const next = new Set(prev);
    for (const a of shownWrites) {
      if (on) next.add(a.ts);
      else next.delete(a.ts);
    }
    return next;
  });
  const run = async (which, fn) => {
    setBusy(which);
    setError(null);
    try {
      await fn(chosen);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      setConfirming(false);
    }
  };
  return /* @__PURE__ */ jsxs2("div", { className: "tpv", children: [
    !unstyled && /* @__PURE__ */ jsx2("style", { children: PLAN_VIEW_CSS }),
    /* @__PURE__ */ jsxs2("div", { className: "tpv-toolbar", children: [
      summary !== "" && /* @__PURE__ */ jsx2("span", { className: "tpv-summary", children: summary }),
      /* @__PURE__ */ jsx2("div", { className: "tpv-kinds", role: "group", "aria-label": "Filter by kind", children: REWRITE_KINDS.filter((k) => !OPTIONAL_KINDS.has(k) || counts[k] > 0).map((k) => /* @__PURE__ */ jsxs2(
        "button",
        {
          type: "button",
          className: `tpv-chip tpv-kind-${k}`,
          "aria-pressed": kinds.has(k),
          onClick: () => toggleKind(k),
          children: [
            k,
            " ",
            /* @__PURE__ */ jsx2("span", { className: "tpv-count", children: counts[k] })
          ]
        },
        k
      )) }),
      /* @__PURE__ */ jsx2(
        "input",
        {
          className: "tpv-search",
          type: "search",
          placeholder: "Filter by text or ts",
          value: query,
          onChange: (e) => setQuery(e.target.value)
        }
      ),
      /* @__PURE__ */ jsx2("span", { className: "tpv-views", role: "group", "aria-label": "View", children: VIEWS.map((v) => /* @__PURE__ */ jsx2("button", { type: "button", className: "tpv-chip", "aria-pressed": view === v, onClick: () => setView(v), children: v }, v)) }),
      view === "thread" && /* @__PURE__ */ jsx2("span", { className: "tpv-views", role: "group", "aria-label": "Show the thread", children: THREAD_MODES.map((m) => /* @__PURE__ */ jsx2("button", { type: "button", className: "tpv-chip", "aria-pressed": mode === m, onClick: () => setMode(m), children: m }, m)) }),
      /* @__PURE__ */ jsx2(Tip, { tip: MERGE_TIP, children: /* @__PURE__ */ jsxs2("label", { className: "tpv-threshold", children: [
        "merge \u2265",
        " ",
        /* @__PURE__ */ jsx2("select", { value: merge, disabled: !diffs, onChange: (e) => setMerge(e.target.value), children: MERGES.map((x) => /* @__PURE__ */ jsx2("option", { value: x, children: x === "never" ? "never" : `${x}%` }, x)) })
      ] }) }),
      /* @__PURE__ */ jsx2(Tip, { tip: PAIR_TIP, children: /* @__PURE__ */ jsxs2("label", { className: "tpv-threshold", children: [
        "pair \u2265",
        " ",
        /* @__PURE__ */ jsx2("select", { value: pair, disabled: !diffs, onChange: (e) => setPair(e.target.value), children: PAIRS.map((x) => /* @__PURE__ */ jsx2("option", { value: x, children: `${x}%` }, x)) })
      ] }) })
    ] }),
    interactive && /* @__PURE__ */ jsxs2("div", { className: "tpv-applybar", children: [
      atomic ? /* @__PURE__ */ jsxs2("span", { children: [
        "All ",
        allWrites.length,
        ": this plan applies as a whole"
      ] }) : /* @__PURE__ */ jsxs2(Fragment2, { children: [
        /* @__PURE__ */ jsxs2("span", { children: [
          chosen.length,
          " of ",
          allWrites.length,
          " selected"
        ] }),
        /* @__PURE__ */ jsx2("button", { type: "button", className: "tpv-link", onClick: () => setAllShown(true), disabled: shownWrites.length === 0, children: "Select shown" }),
        /* @__PURE__ */ jsx2("button", { type: "button", className: "tpv-link", onClick: () => setAllShown(false), disabled: shownWrites.length === 0, children: "Clear shown" })
      ] }),
      /* @__PURE__ */ jsx2("span", { className: "tpv-spacer" }),
      onCheck !== void 0 && /* @__PURE__ */ jsx2("button", { type: "button", className: "tpv-btn", disabled: chosen.length === 0 || busy !== null, onClick: () => run("check", onCheck), children: busy === "check" ? "Checking\u2026" : "Check" }),
      onApply !== void 0 && (confirming ? /* @__PURE__ */ jsxs2("span", { className: "tpv-confirm", children: [
        "Write ",
        chosen.length,
        " message",
        chosen.length === 1 ? "" : "s",
        " to Slack?",
        chosenDeletes > 0 && ` ${chosenDeletes} delete${chosenDeletes === 1 ? "" : "s"} can't be undone.`,
        /* @__PURE__ */ jsx2("button", { type: "button", className: "tpv-btn tpv-primary", disabled: busy !== null, onClick: () => run("apply", onApply), children: busy === "apply" ? "Applying\u2026" : "Apply" }),
        /* @__PURE__ */ jsx2("button", { type: "button", className: "tpv-btn", disabled: busy !== null, onClick: () => setConfirming(false), children: "Cancel" })
      ] }) : /* @__PURE__ */ jsxs2("button", { type: "button", className: "tpv-btn tpv-primary", disabled: chosen.length === 0 || busy !== null, onClick: () => setConfirming(true), children: [
        "Apply ",
        chosen.length,
        "\u2026"
      ] }))
    ] }),
    error !== null && /* @__PURE__ */ jsx2("div", { className: "tpv-error", children: error }),
    shown.length === 0 ? /* @__PURE__ */ jsx2("div", { className: "tpv-empty", children: "No actions match." }) : view === "thread" ? /* @__PURE__ */ jsx2("div", { className: "tpv-threads", children: shownThreads.map((t) => /* @__PURE__ */ jsx2(
      PlanThreadView,
      {
        thread: t,
        mode,
        focused,
        state: (a) => ({
          selectable: interactive && !atomic && writes(a),
          selected: selected.has(a.ts),
          onToggle: () => toggle(a.ts),
          outcome: outcomes[a.ts],
          href: messageHref?.(a)
        }),
        emoji,
        merge: mergeAt(merge),
        pair: Number(pair) / 100,
        renderContent,
        channelName
      },
      `${t.channel}:${t.root ?? (t.items[0].action ?? t.items[0].context).ts}`
    )) }) : /* @__PURE__ */ jsx2("ol", { className: "tpv-actions-list", children: shown.map((a) => /* @__PURE__ */ jsx2(
      ActionRow,
      {
        action: a,
        outcome: outcomes[a.ts],
        selectable: interactive && !atomic && writes(a),
        selected: selected.has(a.ts),
        onToggle: () => toggle(a.ts),
        renderContent,
        href: messageHref?.(a),
        emoji,
        view,
        merge: mergeAt(merge),
        pair: Number(pair) / 100
      },
      a.ts
    )) })
  ] });
}
function ActionRow({ action: a, outcome, selectable, selected, onToggle, renderContent, href, emoji, view, merge, pair }) {
  const render = (c, side) => renderContent?.(c, side, a) ?? /* @__PURE__ */ jsx2(SlackMessage, { content: c, emoji });
  const ts = href === void 0 ? /* @__PURE__ */ jsx2("code", { children: a.ts }) : /* @__PURE__ */ jsx2("a", { href, target: "_blank", rel: "noreferrer", children: /* @__PURE__ */ jsx2("code", { children: a.ts }) });
  return /* @__PURE__ */ jsxs2("li", { className: `tpv-action tpv-action-${a.kind}`, children: [
    /* @__PURE__ */ jsxs2("div", { className: "tpv-action-head", children: [
      selectable && /* @__PURE__ */ jsx2("input", { type: "checkbox", checked: selected, onChange: onToggle, "aria-label": `Select ${a.ts}` }),
      /* @__PURE__ */ jsx2("span", { className: `tpv-badge tpv-kind-${a.kind}`, children: a.kind }),
      ts,
      a.thread_ts !== null && /* @__PURE__ */ jsxs2("span", { className: "tpv-muted", children: [
        "in thread ",
        a.thread_ts
      ] }),
      a.reason !== null && /* @__PURE__ */ jsx2("span", { className: "tpv-reason", children: a.reason }),
      outcome !== void 0 && /* @__PURE__ */ jsxs2("span", { className: `tpv-status tpv-status-${outcome.status}`, title: outcome.error, children: [
        outcome.status,
        outcome.new_ts !== void 0 ? ` \u2192 ${outcome.new_ts}` : "",
        outcome.error !== void 0 ? `: ${outcome.error}` : ""
      ] })
    ] }),
    senderChanged(a) && a.new !== null && a.old !== null && /* @__PURE__ */ jsxs2("div", { className: "tpv-sender-change", children: [
      "Sender: ",
      describeSender(a.old.sender),
      " \u2192 ",
      describeSender(a.new.sender)
    ] }),
    a.new !== null && a.old !== null && writes(a) && !sameFiles(a.old, a.new) && /* @__PURE__ */ jsxs2("div", { className: "tpv-sender-change", children: [
      "Files: ",
      a.old.files.join(", ") || "none",
      " \u2192 ",
      a.new.files.join(", ") || "none"
    ] }),
    a.old === null ? /* @__PURE__ */ jsxs2("div", { className: "tpv-single", children: [
      /* @__PURE__ */ jsx2("div", { className: "tpv-side-label", children: "New" }),
      render(a.new, "new")
    ] }) : a.kind === "delete" ? /* @__PURE__ */ jsx2("div", { className: "tpv-single tpv-struck", children: render(a.old, "old") }) : a.new === null || !writes(a) ? /* @__PURE__ */ jsx2("div", { className: "tpv-single", children: render(a.old, "old") }) : view === "lines" ? /* @__PURE__ */ jsx2(Diff, { from: a.old.text, to: a.new.text }) : renderContent?.(a.old, "old", a) === void 0 && renderContent?.(a.new, "new", a) === void 0 ? /* @__PURE__ */ jsx2(Suspense2, { fallback: /* @__PURE__ */ jsx2("div", { className: "tpv-muted", children: "Diffing\u2026" }), children: /* @__PURE__ */ jsx2(RewriteDiff, { action: a, view: "compact", merge, pair, emoji }) }) : /* @__PURE__ */ jsxs2("div", { className: "tpv-sides", children: [
      /* @__PURE__ */ jsxs2("div", { className: "tpv-side", children: [
        /* @__PURE__ */ jsx2("div", { className: "tpv-side-label", children: "Now" }),
        render(a.old, "old")
      ] }),
      /* @__PURE__ */ jsxs2("div", { className: "tpv-side", children: [
        /* @__PURE__ */ jsx2("div", { className: "tpv-side-label", children: "Planned" }),
        render(a.new, "new")
      ] })
    ] })
  ] });
}
function Diff({ from, to }) {
  const lines = lineDiff(from, to);
  if (lines.every((l) => l.op === " ")) return /* @__PURE__ */ jsx2("div", { className: "tpv-muted tpv-diff-none", children: "Text unchanged (blocks or sender change)." });
  return /* @__PURE__ */ jsx2("pre", { className: "tpv-diff", children: lines.map((l, i) => /* @__PURE__ */ jsxs2("span", { className: l.op === "-" ? "tpv-del" : l.op === "+" ? "tpv-add" : void 0, children: [
    l.op,
    l.text,
    "\n"
  ] }, i)) });
}
export {
  ActionDiff,
  BlockView,
  COMMON_EMOJI,
  Diff,
  Emoji,
  MERGE_DEFAULT,
  MentionNames,
  Mrkdwn,
  PAIR_DEFAULT,
  PLAN_VIEW_CSS,
  PlanView,
  SlackMessage,
  THREAD_MODES,
  inline,
  planThreads,
  slackOrder,
  tsCompare
};
//# sourceMappingURL=plan-view.js.map