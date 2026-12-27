/**
 * What `push` or `promote` would do, drawn in the viewer's main pane (`specs/viewer-pending-changes.md`, phase 2):
 * per thread, each action with its `[n]` index, and its sides: what Slack has now on the left, what would be sent on
 * the right, each side with its changes marked (`slack`), or as one word-level diff (`compact`, as the history panel
 * draws a version); `source` and `blocks` show each side's card. A change draws with `ActionDiff`, as `PlanView` draws a
 * bulk rewrite's. Unchanged messages (SKIP) are folded. A plan is a snapshot of Slack and of the files at its revision:
 * `stale` says the files have moved since, and only `onRefresh` asks again (each plan costs Slack calls).
 *
 * A push to the session's self-DM staging can be sent from here (`send`; `specs/done/viewer-editing.md`, Phase 3): the
 * button asks once, then the server sends exactly this plan, or refuses if it has changed since. With nothing to send
 * to Slack, it still pushes when the gist mirror is behind (`gistBehind`): `slck push` updates the gist either way.
 */
import { useState, type ReactNode } from "react";
import { revLabel } from "../versions/index.js";
import { ActionDiff } from "../plan-view/diff.js";
import { msgLabel, Tip, type ImageSrc } from "./render.js";
import { Card, sideData, SlackMessage, type Blob, type Placed } from "./views.js";
import type { ItemOp, Plan, PlanAction, PlanThread, PushOutcome, View } from "./types.js";

/** Sending a push plan from the page: `onSend` pushes it, `sending` while it runs, `outcome` once it has. */
export interface Send {
  onSend: () => void;
  sending: boolean;
  outcome: PushOutcome | null;
}

/** A plan's changes: its non-SKIP actions, and the threads it deletes whole. */
export const changeCount = (plan: Plan): number => plan.threads.reduce((n, t) => n + t.actions.filter((a) => a.type !== "skip").length, 0) + plan.deleted.length;

function Outcome({ o }: { o: PushOutcome }): ReactNode {
  if (o.kind === "sent") {
    return (
      <div className="tvp-sent">
        <b>pushed</b>
        <pre>{o.lines.join("\n")}</pre>
      </div>
    );
  }
  return <div className="tvp-warn">{[o.error, ...(o.kind === "failed" ? o.lines : [])].join("\n")}</div>;
}

/** Each side of an action as the views place messages: `a` is what Slack has, `b` what would be sent. */
function sides(x: PlanAction): [Placed | null, Placed | null] {
  const at = (side: "a" | "b", op: ItemOp): Placed | null => {
    const msg = side === "a" ? x.a : x.b;
    return msg === null ? null : { msg, side, index: x.index, op, moved: false };
  };
  switch (x.type) {
    case "edit":
      return [at("a", "edit"), at("b", "edit")];
    case "post":
      return [null, at("b", "ins")];
    case "delete":
      return [at("a", "del"), null];
    case "skip":
      return [null, at("b", "same")];
    case "react":
      return [null, null];
  }
}

function ActionView({ x, view, plan, blob, src }: { x: PlanAction; view: View; plan: Plan; blob: Blob; src: ImageSrc }): ReactNode {
  const data = sideData({ sha: plan.revision ?? "", platform: "slack", me: plan.me, emoji: plan.emoji, unicode: plan.unicode, threads: [] }, blob);
  const [a, b] = sides(x);
  const draw = (p: Placed | null) =>
    p === null ? (
      <div className="tvv-split-empty" />
    ) : view === "source" || view === "blocks" ? (
      <Card p={p} view={view} />
    ) : (
      <div className="tvs-pane tvp-side">
        <SlackMessage p={p} data={data} blob={blob} grouped={false} removed={false} />
      </div>
    );
  return (
    <div className="tvp-action" data-type={x.type}>
      <div className="tvp-action-head">
        <span className={`tvp-type tvp-type-${x.type}`}>{x.type.toUpperCase()}</span>
        <span>{msgLabel(x.index)}</span>
        {x.ts !== null && <code>{x.ts}</code>}
        {x.type === "react" && <span>{[...(x.add ?? []).map((n) => `+${n}`), ...(x.remove ?? []).map((n) => `−${n}`)].join(" ")}</span>}
      </div>
      {x.type === "react" ? null : x.type === "skip" ? (
        draw(b)
      ) : view === "source" || view === "blocks" ? (
        <div className="tvx-row">
          {draw(a)}
          {draw(b)}
        </div>
      ) : (
        x.diff && <ActionDiff diff={x.diff} view={view === "compact" ? "compact" : "slack"} label={msgLabel(x.index)} emoji={data.emoji} src={src} />
      )}
    </div>
  );
}

function ThreadPlan({ t, view, plan, blob, src }: { t: PlanThread; view: View; plan: Plan; blob: Blob; src: ImageSrc }): ReactNode {
  const [all, setAll] = useState(false);
  const skips = t.actions.filter((x) => x.type === "skip").length;
  const shown = all ? t.actions : t.actions.filter((x) => x.type !== "skip");
  return (
    <section className="tvv-thread tvp-thread">
      <div className="tvp-thread-head">
        <b>{t.file ?? t.slug}</b>
        {t.ts !== null && <code>{t.ts}</code>}
        <span className="tvp-count">{t.actions.length === skips ? "nothing to send" : `${t.actions.length - skips} to send`}</span>
        {skips > 0 && (
          <button type="button" className="tpv-link" onClick={() => setAll(!all)}>
            {all ? "hide unchanged" : `${skips} unchanged`}
          </button>
        )}
      </div>
      {shown.length > 0 && (
        <div className="tvx-rows">
          {view !== "compact" && (
            <div className="tvx-row tvp-columns">
              <span>in Slack now</span>
              <span>would be sent</span>
            </div>
          )}
          {shown.map((x) => (
            <ActionView key={`${x.type}:${x.index}`} x={x} view={view} plan={plan} blob={blob} src={src} />
          ))}
        </div>
      )}
    </section>
  );
}

export function PlanPane({
  plan,
  view,
  stale,
  fetching,
  blob,
  src,
  onRefresh,
  onClose,
  send,
  gistBehind = 0,
}: {
  plan: Plan;
  view: View;
  stale: boolean;
  fetching: boolean;
  blob: Blob;
  src: ImageSrc;
  onRefresh: () => void;
  onClose: () => void;
  send?: Send;
  /** How many versions the gist mirror is behind (`Sync.gist`): a push with nothing to send to Slack still updates
   * it, as `slck push` always pushes the gist. */
  gistBehind?: number;
}): ReactNode {
  const what = plan.kind === "push" ? `push → ${plan.remote}` : `promote ${plan.threads[0]?.slug ?? ""} → ${plan.remote}`;
  const [confirming, setConfirming] = useState(false);
  const changes = changeCount(plan);
  const gistOnly = changes === 0 && plan.kind === "push" && gistBehind > 0;
  const gistLag = `${gistBehind} version${gistBehind === 1 ? "" : "s"} behind`;
  const blocked = stale ? "the files changed since this plan: refresh first" : changes === 0 && !gistOnly ? "nothing to send" : null;
  const tip = blocked ?? (gistOnly ? `Nothing to send to Slack, but the gist mirror is ${gistLag}: push updates it.` : "Send this plan to your self-DM, as `slck push` would (it asks first).");
  return (
    <div className="tvp-plan">
      <div className="tvp-head">
        <b>{what}</b>
        <code>{plan.channel}</code>
        <span>
          files at <code>{plan.revision === null ? "–" : revLabel(plan.revision)}</code>
        </span>
        {stale && <span className="tvp-stale">stale: the files changed since</span>}
        <span className="tpv-spacer" />
        {send && (
          <Tip tip={tip}>
            <button type="button" className="tpv-btn tvp-send" disabled={blocked !== null || fetching || send.sending} onClick={() => setConfirming(true)}>
              {send.sending ? "pushing…" : "push"}
            </button>
          </Tip>
        )}
        <button type="button" className="tpv-btn" disabled={fetching} onClick={onRefresh}>
          {fetching ? "planning…" : "refresh"}
        </button>
        <button type="button" className="tpv-btn" onClick={onClose}>
          close
        </button>
      </div>
      {send && confirming && blocked === null && !send.sending && (
        <div className="tvp-confirm">
          {gistOnly ? (
            <span>Nothing to send to your self-DM: update the gist mirror ({gistLag})?</span>
          ) : (
            <span>
              Send {changes} change{changes === 1 ? "" : "s"} to your self-DM (<code>{plan.channel}</code>)?
            </span>
          )}
          <button
            type="button"
            className="tpv-btn tvp-send"
            onClick={() => {
              setConfirming(false);
              send.onSend();
            }}
          >
            send
          </button>
          <button type="button" className="tpv-btn" onClick={() => setConfirming(false)}>
            cancel
          </button>
        </div>
      )}
      {send?.outcome && <Outcome o={send.outcome} />}
      {plan.notes.length > 0 && (
        <div className="tvp-notes">
          {plan.notes.map((n, i) => (
            <div key={i}>{n}</div>
          ))}
        </div>
      )}
      {plan.warnings.length > 0 && <div className="tvp-warn">{plan.warnings.join("\n")}</div>}
      {plan.deleted.length > 0 && (
        <div className="tvp-warn">
          {plan.deleted.map((d) => `${d.slug}: the whole thread (${d.ts ?? "–"}); its file is gone`).join("\n")}
        </div>
      )}
      {plan.threads.map((t) => (
        <ThreadPlan key={t.slug} t={t} view={view} plan={plan} blob={blob} src={src} />
      ))}
    </div>
  );
}
