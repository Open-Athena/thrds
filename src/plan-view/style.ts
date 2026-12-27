/** `PlanView`'s stylesheet: `tpv-` classes, colors as custom properties on `.tpv` (light, and dark via the OS or `data-theme`). */
export const PLAN_VIEW_CSS = `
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
