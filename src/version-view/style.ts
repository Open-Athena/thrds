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
.tvv-home { font-size: 12px; color: var(--tpv-accent); text-decoration: none; align-self: flex-start; }
.tvv-home:hover { text-decoration: underline; }
.tvv-revs { list-style: none; margin: 0; padding: 0; overflow-y: auto; flex: 1; }
.tvv-rev { padding: 7px 12px; border-bottom: 1px solid var(--tpv-border); cursor: pointer; display: flex; flex-direction: column; gap: 2px; border-left: 3px solid transparent; }
.tvv-rev:hover { background: color-mix(in srgb, var(--tpv-accent) 6%, transparent); }
.tvv-rev[aria-selected="true"] { background: color-mix(in srgb, var(--tpv-accent) 14%, transparent); border-left-color: var(--tpv-accent); }
.tvv-rev[data-base="true"] { border-left-color: var(--tpv-muted); border-left-style: dashed; }
.tvv-rev-top { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; font-size: 12px; color: var(--tpv-muted); }
.tvv-sha { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--tpv-fg); }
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
.tvv-rev-title { display: block; font-size: 13px; overflow-wrap: anywhere; }
.tvv-rev-subject { font-size: 12px; color: var(--tpv-muted); font-style: italic; overflow-wrap: anywhere; }
.tvv-rev-snippet { font-size: 12px; color: var(--tpv-muted); overflow-wrap: anywhere; }
.tvv-rev-snippet ins, .tvv-rev-snippet del { color: var(--tpv-fg); }
.tvv-rev[data-ws-only] { opacity: 0.6; }
.tvv-rev[data-bookkeeping] .tvv-rev-title { color: var(--tpv-muted); }
.tvv-bookkeeping .tpv-link { font-size: 12px; }
.tvv-sync-ok { color: var(--tpv-muted); }
.tvv-sync-differs { color: var(--tvx-edit); }
.tvv-ref { font-size: 11px; font-weight: 600; padding: 0 6px; border-radius: 999px; border: 1px solid var(--tpv-accent); color: var(--tpv-accent); }
.tvv-following { background: var(--tpv-accent); color: #ffffff; }
.tvv-kind { font-size: 11px; font-weight: 600; }
.tvv-kind-edit { color: var(--tpv-edit); }
.tvv-kind-pull, .tvv-kind-fetch { color: var(--tpv-repost); }
.tvv-kind-push, .tvv-kind-promote { color: var(--tpv-post); }
.tvv-kind-migrate, .tvv-kind-reorder, .tvv-kind-thrds, .tvv-kind-init { color: var(--tpv-muted); }
.tvv-kind-worktree { color: var(--tvx-edit); font-style: italic; }
.tvv-kind-adopt { color: var(--tpv-repost); }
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
.tvv-state-posted { color: var(--tpv-post); }
.tvv-state-dropped { color: var(--tpv-delete); }
.tvv-state-draft, .tvv-state-ready { color: var(--tpv-muted); }
.tvv-messages { padding: 4px 10px 8px; display: flex; flex-direction: column; }
.tvv-expand { margin: 4px 0; font-size: 13px; }
.tvv-split { padding: 4px 10px 8px; }
.tvv-split-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 14px; }
.tvv-split-head { font-size: 12px; color: var(--tpv-muted); padding: 4px 10px 0; display: grid; grid-template-columns: 1fr 1fr; column-gap: 14px; }
.tvv-split-cell { min-width: 0; border-bottom: 1px solid color-mix(in srgb, var(--tpv-border) 60%, transparent); }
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
.tpv { --tvx-edit: #b07d00; }
@media (prefers-color-scheme: dark) {
  .tpv { --tvx-edit: #e0b23a; }
}
.tvs-split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; padding: 10px; }
.tvs-split .tvs-pane { margin: 0; max-width: none; }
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
}
.tve-msg { position: relative; }
.tve-msg[data-can-edit] > :first-child { cursor: text; }
.tve-bar { position: absolute; top: -10px; right: 10px; z-index: 2; display: none; gap: 1px; padding: 1px 3px; background: var(--tpv-panel); border: 1px solid var(--tpv-border); border-radius: 6px; box-shadow: 0 1px 3px rgb(0 0 0 / 12%); }
.tve-msg:hover > .tve-bar, .tve-msg:focus-within > .tve-bar { display: inline-flex; }
.tvv-messages .tve-bar { right: 72px; }
.tve-bar button { font-size: 12px; padding: 1px 6px; border: 0; border-radius: 4px; background: none; color: var(--tpv-muted); cursor: pointer; }
.tve-bar button:hover { color: var(--tpv-fg); background: color-mix(in srgb, var(--tpv-accent) 12%, transparent); }
.tve-bar .tve-danger { color: var(--tpv-del-fg); font-weight: 600; }
.tve-discard-at { margin-left: auto; }
.tvv-rev-top .tve-discard { font-size: 12px; }
.tvv-rev-top .tve-discard.tve-danger { color: var(--tpv-del-fg) !important; font-weight: 600; }
.tve-editor { display: flex; flex-direction: column; gap: 6px; margin: 6px 0; padding: 8px 10px; border: 1px solid var(--tpv-accent); border-radius: 8px; background: var(--tpv-panel); }
.tve-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; font-size: 12px; }
.tve-editor textarea { width: 100%; box-sizing: border-box; padding: 6px 8px; border: 1px solid var(--tpv-border); border-radius: 6px; background: var(--tpv-bg); color: var(--tpv-fg); font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; resize: vertical; }
.tve-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 12px; }
.tve-save:not(:disabled) { border-color: var(--tpv-accent); color: var(--tpv-accent); font-weight: 600; }
.tve-preview { padding-top: 6px; border-top: 1px dashed var(--tpv-border); }
.tve-notice { margin: 0 0 8px; padding: 6px 10px; border: 1px solid var(--tvx-edit); border-radius: 6px; font-size: 13px; }
.tve-notice .tpv-link { margin-left: 8px; }
.tve-notice pre { margin: 4px 0 0; white-space: pre-wrap; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
@media (hover: none) {
  .tve-msg > .tve-bar { position: static; display: inline-flex; flex-wrap: wrap; margin: 2px 0 4px; box-shadow: none; }
}
`;
