/**
 * A rewrite action's diff, drawn: the versions engine diffs what Slack has against what would be sent
 * (`versions/rewrite.ts`), and `ActionDiff` draws it. `PlanView` loads this module lazily (`React.lazy`), so the engine
 * and its emoji table load only once a diff is shown.
 */
import { useMemo, type ReactNode } from "react";
import type { PlannedAction } from "../rewrite.js";
import { MergeAt } from "../version-view/render.js";
import type { MessageDiff } from "../version-view/types.js";
import { rewriteDiff } from "../versions/rewrite.js";
import { ActionDiff, type DiffView } from "./diff.js";
import type { EmojiMap } from "./slack.js";

export interface RewriteDiffProps {
  action: PlannedAction;
  view: DiffView;
  /** `MergeAt`: an edited line at least this similar draws as one line (`compact`, `inline`); `Infinity`: never. */
  merge: number;
  /** The engine's `pair` threshold. */
  pair: number;
  emoji?: EmojiMap;
}

export default function RewriteDiff({ action, view, merge, pair, emoji }: RewriteDiffProps): ReactNode {
  const diff = useMemo(() => rewriteDiff(action, pair) as unknown as MessageDiff, [action, pair]);
  return (
    <MergeAt.Provider value={merge}>
      <ActionDiff diff={diff} view={view} label="" emoji={emoji} />
    </MergeAt.Provider>
  );
}
