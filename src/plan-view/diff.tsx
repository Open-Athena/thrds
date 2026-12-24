/**
 * One message's change, drawn from the versions engine's message diff (`Differ.messageDiff`): `slack`, each side as
 * Slack would show it, removals marked on the left and additions on the right; `compact`, one message with both marked
 * inline; `inline`, that message's body alone, for drawing inside a message's own chrome (`PlanView`'s thread).
 * `PlanView` (a bulk rewrite's review) and the version viewer's plan pane both draw an action with it, so the two draw
 * a change alike.
 */
import type { ReactNode } from "react";
import { DiffBlocks, MessageView, type ImageSrc } from "../version-view/render.js";
import type { MessageDiff } from "../version-view/types.js";
import type { EmojiMap } from "./slack.js";

export type DiffView = "slack" | "compact" | "inline";

export interface ActionDiffProps {
  diff: MessageDiff;
  view: DiffView;
  /** The message's label in its head (`[n]`, a ts). */
  label: string;
  emoji?: EmojiMap;
  /** An image's URL; default: its own. */
  src?: ImageSrc;
}

const own: ImageSrc = (ref) => ref.url;

export function ActionDiff({ diff, view, label, emoji, src = own }: ActionDiffProps): ReactNode {
  if (view === "compact") return <MessageView m={diff} label={label} side="both" emoji={emoji} src={src} />;
  if (view === "inline") return <DiffBlocks m={diff} side="both" emoji={emoji} src={src} />;
  return (
    <div className="tvx-row tvv-sides">
      {diff.op === "ins" ? <div className="tvv-split-empty" /> : <MessageView m={diff} label={label} side="a" emoji={emoji} src={src} />}
      {diff.op === "del" ? <div className="tvv-split-empty" /> : <MessageView m={diff} label={label} side="b" emoji={emoji} src={src} />}
    </div>
  );
}
