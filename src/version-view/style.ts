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
.tvv-gh { border-radius: 3px; }
.tvv-gh-del { background: var(--tpv-del-bg); }
.tvv-gh-ins { background: var(--tpv-add-bg); }
.tvv-gh del.tvv-del, .tvv-gh ins.tvv-ins { color: inherit; text-decoration: none; }
.tvv-gh del.tvv-del { background: color-mix(in srgb, var(--tpv-del-fg) 28%, var(--tpv-del-bg)); }
.tvv-gh ins.tvv-ins { background: color-mix(in srgb, var(--tpv-add-fg) 28%, var(--tpv-add-bg)); }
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
`;
