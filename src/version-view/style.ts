/** The version viewer's stylesheet: `PlanView`'s (`tpv-` classes and colors), plus `tvv-` classes for the timeline and diffs. */
import { PLAN_VIEW_CSS } from "../plan-view/style.js";

export const VERSION_VIEW_CSS =
  PLAN_VIEW_CSS +
  `
.tvv-app { display: grid; grid-template-columns: minmax(260px, 340px) minmax(0, 1fr); height: 100vh; }
.tvv-app.tvv-with-history { grid-template-columns: minmax(260px, 340px) minmax(0, 1fr) minmax(300px, 420px); }
.tvv-rail { border-right: 1px solid var(--tpv-border); display: flex; flex-direction: column; min-height: 0; background: var(--tpv-panel); }
.tvv-rail-head { padding: 10px 12px 8px; border-bottom: 1px solid var(--tpv-border); display: flex; flex-direction: column; gap: 6px; }
.tvv-session { font-weight: 700; font-size: 15px; overflow-wrap: anywhere; }
.tvv-revs { list-style: none; margin: 0; padding: 0; overflow-y: auto; flex: 1; }
.tvv-rev { padding: 7px 12px; border-bottom: 1px solid var(--tpv-border); cursor: pointer; display: flex; flex-direction: column; gap: 2px; border-left: 3px solid transparent; }
.tvv-rev:hover { background: color-mix(in srgb, var(--tpv-accent) 6%, transparent); }
.tvv-rev[aria-selected="true"] { background: color-mix(in srgb, var(--tpv-accent) 14%, transparent); border-left-color: var(--tpv-accent); }
.tvv-rev[data-base="true"] { border-left-color: var(--tpv-muted); border-left-style: dashed; }
.tvv-rev-top { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; font-size: 12px; color: var(--tpv-muted); }
.tvv-sha { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--tpv-fg); }
.tvv-rev[data-worktree] .tvv-sha { font-style: italic; color: var(--tvx-edit); }
.tvp-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 4px 0 8px; }
.tvp-stale { font-size: 11px; font-weight: 600; padding: 0 6px; border-radius: 999px; background: var(--tvx-edit); color: #ffffff; }
.tvp-notes { font-size: 12px; color: var(--tpv-muted); padding: 0 0 6px; }
.tvp-warn { margin: 0 0 8px; padding: 6px 10px; border: 1px solid var(--tvx-edit); border-radius: 6px; white-space: pre-wrap; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
.tvp-thread-head { display: flex; gap: 8px; align-items: baseline; padding: 8px 10px 0; }
.tvp-count { font-size: 12px; color: var(--tpv-muted); }
.tvp-columns { font-size: 11px; color: var(--tpv-muted); text-transform: uppercase; letter-spacing: 0.04em; }
.tvp-action { display: flex; flex-direction: column; gap: 4px; }
.tvp-action-head { display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--tpv-muted); }
.tvp-type { font-size: 11px; font-weight: 700; padding: 0 6px; border-radius: 4px; border: 1px solid currentColor; }
.tvp-type-edit { color: var(--tvx-edit); }
.tvp-type-post { color: var(--tpv-add-fg); }
.tvp-type-delete { color: var(--tpv-del-fg); }
.tvp-type-skip { color: var(--tpv-muted); }
.tvp-type-react { color: var(--tpv-accent); }
.tvp-side.tvs-pane { margin: 0; max-width: none; }
.tvp-confirm { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0 0 8px; padding: 6px 10px; border: 1px solid var(--tpv-accent); border-radius: 6px; font-size: 13px; }
.tvp-sent { margin: 0 0 8px; padding: 6px 10px; border: 1px solid var(--tpv-add-fg); border-radius: 6px; font-size: 12px; }
.tvp-sent pre { margin: 4px 0 0; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; }
.tvp-send:not(:disabled) { border-color: var(--tpv-accent); color: var(--tpv-accent); font-weight: 600; }
.tvv-rev-msg { font-size: 13px; overflow-wrap: anywhere; }
.tvv-rev-summary { font-size: 12px; color: var(--tpv-muted); overflow-wrap: anywhere; }
.tvv-ref { font-size: 11px; font-weight: 600; padding: 0 6px; border-radius: 999px; border: 1px solid var(--tpv-accent); color: var(--tpv-accent); }
.tvv-ref-HEAD { background: var(--tpv-accent); color: #ffffff; }
.tvv-kind { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.03em; }
.tvv-kind-edit { color: var(--tpv-edit); }
.tvv-kind-pull, .tvv-kind-fetch { color: var(--tpv-repost); }
.tvv-kind-push, .tvv-kind-promote { color: var(--tpv-post); }
.tvv-kind-migrate, .tvv-kind-reorder, .tvv-kind-thrds, .tvv-kind-init { color: var(--tpv-muted); }
.tvv-rev[data-kind="pull"] { box-shadow: inset 3px 0 0 var(--tpv-repost); }
.tvv-main { min-width: 0; min-height: 0; overflow-y: auto; padding: 12px 18px 40px; }
.tvv-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 10px; position: sticky; top: -12px; padding: 8px 0; background: var(--tpv-bg); z-index: 1; border-bottom: 1px solid var(--tpv-border); }
.tvv-range { font-size: 13px; display: inline-flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.tvv-summary { font-size: 13px; color: var(--tpv-muted); flex-basis: 100%; }
.tvv-thread { border: 1px solid var(--tpv-border); border-radius: 8px; margin-bottom: 14px; min-width: 0; }
.tvv-thread-same { opacity: 0.92; }
.tvv-thread-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 6px 10px; border-bottom: 1px solid var(--tpv-border); background: var(--tpv-panel); border-radius: 8px 8px 0 0; font-size: 13px; }
.tvv-file { font: 600 13px ui-monospace, SFMono-Regular, Menlo, monospace; }
.tvv-target, .tvv-event { color: var(--tpv-muted); }
.tvv-event { border: 1px dashed var(--tpv-border); border-radius: 4px; padding: 0 6px; }
.tvv-badge { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.03em; padding: 0 6px; border-radius: 4px; border: 1px solid currentColor; }
.tvv-op-badge-edit { color: var(--tpv-edit); }
.tvv-op-badge-ins { color: var(--tpv-add-fg); }
.tvv-op-badge-del { color: var(--tpv-del-fg); }
.tvv-op-badge-same { color: var(--tpv-repost); }
.tvv-state-posted { color: var(--tpv-post); }
.tvv-state-dropped { color: var(--tpv-delete); }
.tvv-state-draft, .tvv-state-ready { color: var(--tpv-muted); }
.tvv-messages { padding: 4px 10px 8px; display: flex; flex-direction: column; }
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
.tvv-expand { margin: 4px 0; font-size: 13px; }
.tvv-split { padding: 4px 10px 8px; }
.tvv-split-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 14px; }
.tvv-split-head { font-size: 12px; color: var(--tpv-muted); padding: 4px 10px 0; display: grid; grid-template-columns: 1fr 1fr; column-gap: 14px; }
.tvv-split-cell { min-width: 0; border-bottom: 1px solid color-mix(in srgb, var(--tpv-border) 60%, transparent); }
.tvv-split-empty { background: repeating-linear-gradient(45deg, transparent, transparent 6px, color-mix(in srgb, var(--tpv-border) 40%, transparent) 6px, color-mix(in srgb, var(--tpv-border) 40%, transparent) 7px); }
.tvv-file-diff { border: 1px solid var(--tpv-border); border-radius: 8px; margin-bottom: 14px; overflow: hidden; }
.tvv-file-name { font: 600 13px ui-monospace, SFMono-Regular, Menlo, monospace; padding: 6px 10px; background: var(--tpv-panel); border-bottom: 1px solid var(--tpv-border); }
.tvv-patch { margin: 0; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-x: auto; }
.tvv-patch span { display: block; padding: 0 10px; white-space: pre-wrap; overflow-wrap: anywhere; }
.tvv-patch .tvv-p-add { background: var(--tpv-add-bg); color: var(--tpv-add-fg); }
.tvv-patch .tvv-p-del { background: var(--tpv-del-bg); color: var(--tpv-del-fg); }
.tvv-patch .tvv-p-hunk { color: var(--tpv-accent); background: color-mix(in srgb, var(--tpv-accent) 8%, transparent); }
.tvv-patch .tvv-p-meta { color: var(--tpv-muted); }
.tvv-history { border-left: 1px solid var(--tpv-border); overflow-y: auto; padding: 10px 12px; background: var(--tpv-panel); min-height: 0; }
.tvv-history-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-weight: 600; }
.tvv-version { border: 1px solid var(--tpv-border); border-radius: 8px; padding: 6px 10px; margin-bottom: 10px; background: var(--tpv-bg); }
.tvv-version-head { font-size: 12px; color: var(--tpv-muted); display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.tvv-tip { font-size: 12px; padding: 4px 8px; border-radius: 6px; background: var(--tpv-fg); color: var(--tpv-bg); max-width: 480px; overflow-wrap: anywhere; z-index: 10; }
.tvv-tip code { color: inherit; background: none; border: none; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
.tvv-error-note { color: var(--tpv-del-fg); }
.tvv-current { outline: 2px solid var(--tpv-accent); outline-offset: 2px; border-radius: 3px; }
.tvv-filter { width: 100%; padding: 4px 8px; border: 1px solid var(--tpv-border); border-radius: 6px; background: var(--tpv-bg); color: var(--tpv-fg); font: inherit; font-size: 13px; }
.tvv-modes { display: inline-flex; gap: 4px; }
.tvv-mode { border: 1px solid var(--tpv-border); background: var(--tpv-bg); border-radius: 6px; padding: 2px 10px; cursor: pointer; font-size: 13px; }
.tvv-mode[aria-pressed="true"] { border-color: var(--tpv-accent); color: var(--tpv-accent); font-weight: 600; }
.tvv-hint { font-size: 12px; color: var(--tpv-muted); }
.tvv-hint kbd { font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; border: 1px solid var(--tpv-border); border-radius: 3px; padding: 0 4px; }
.tvv-mode:disabled { opacity: 0.45; cursor: default; }
.tvv-views-note { font-size: 12px; color: var(--tpv-muted); }
.tvx-thread { overflow: hidden; }
.tvx-cards, .tvx-rows { padding: 6px 10px 10px; display: flex; flex-direction: column; gap: 8px; }
.tvx-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 14px; }
.tvx-card { border: 1px solid var(--tpv-border); border-radius: 6px; min-width: 0; overflow: hidden; }
.tvx-card-head { display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--tpv-muted); padding: 3px 8px; background: var(--tpv-panel); border-bottom: 1px solid var(--tpv-border); }
.tvx-card-head b { color: var(--tpv-fg); }
pre.tvx-src, pre.tvx-json { margin: 0; padding: 6px 8px; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.tvs-pane pre.tvx-src { padding: 0; }
/* Changed messages: a bar on the left, green for added, red for removed, amber for edited; nothing for unchanged. */
.tvx-card[data-op="ins"], .tvs-msg[data-op="ins"] { box-shadow: inset 3px 0 0 var(--tpv-add-fg); }
.tvx-card[data-op="del"], .tvs-msg[data-op="del"] { box-shadow: inset 3px 0 0 var(--tpv-del-fg); }
.tvx-card[data-op="edit"], .tvs-msg[data-op="edit"] { box-shadow: inset 3px 0 0 var(--tvx-edit); }
.tvx-card[data-op="edit"][data-side="a"], .tvs-msg[data-op="edit"][data-side="a"] { box-shadow: inset 3px 0 0 var(--tpv-del-fg); }
.tvs-msg[data-removed="true"] { opacity: 0.5; }
.tvs-msg[data-removed="true"] .tvs-text { text-decoration: line-through; text-decoration-color: var(--tpv-del-fg); }
/* Slack's thread pane: Lato 15px, 36px rounded-square avatars, a "N replies" rule, its light and dark themes. */
.tpv { --tvx-edit: #b07d00; --tvs-bg: #ffffff; --tvs-fg: #1d1c1d; --tvs-muted: #616061; --tvs-border: #e2e2e2; --tvs-link: #1264a3; --tvs-hover: #f8f8f8; --tvs-code-fg: #e01e5a; --tvs-code-bg: rgba(29, 28, 29, 0.04); --tvs-code-border: rgba(29, 28, 29, 0.13); --tvs-quote: #dddddd; --tvs-mention-bg: rgba(29, 155, 209, 0.1); --tvs-mention-fg: #1264a3; }
@media (prefers-color-scheme: dark) {
  .tpv { --tvx-edit: #e0b23a; --tvs-bg: #1a1d21; --tvs-fg: #d1d2d3; --tvs-muted: #ababad; --tvs-border: #35373b; --tvs-link: #1d9bd1; --tvs-hover: #222529; --tvs-code-fg: #e8912d; --tvs-code-bg: rgba(232, 232, 232, 0.04); --tvs-code-border: rgba(232, 232, 232, 0.13); --tvs-quote: #545454; --tvs-mention-bg: rgba(29, 155, 209, 0.1); --tvs-mention-fg: #1d9bd1; }
}
.tvs-split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; padding: 10px; }
.tvs-pane { font-family: Lato, "Slack-Lato", "Helvetica Neue", Helvetica, "Segoe UI", Arial, sans-serif; font-size: 15px; line-height: 1.46668; background: var(--tvs-bg); color: var(--tvs-fg); max-width: 720px; margin: 10px auto; border: 1px solid var(--tvs-border); border-radius: 8px; overflow: hidden; }
.tvs-split .tvs-pane { margin: 0; max-width: none; }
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
/* Phones: Slack's mobile thread view has no pane frame; the rail is a drawer. */
.tvv-drawer-btn { display: none; }
@media (max-width: 760px) {
  .tvv-app, .tvv-app.tvv-with-history { grid-template-columns: minmax(0, 1fr); }
  .tvv-rail { display: none; }
  .tvv-app.tvv-drawer-open .tvv-rail { display: flex; position: fixed; inset: 0 auto 0 0; width: min(86vw, 340px); z-index: 20; box-shadow: 0 0 24px rgba(0, 0, 0, 0.35); }
  .tvv-drawer-btn { display: inline-block; }
  .tvv-history { position: fixed; inset: 0; z-index: 15; }
  .tvv-main { padding: 8px 8px 40px; }
  .tvs-split, .tvx-row, .tvv-split-row { grid-template-columns: minmax(0, 1fr); }
  .tvs-pane { border-radius: 0; border-left: none; border-right: none; margin: 0; max-width: none; }
  .tvs-msg { padding: 8px 12px; }
}
`;
