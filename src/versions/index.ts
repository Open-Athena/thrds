/**
 * The version viewer's diff engine (`thrds.versions`, ported): from a session's commits and files, the JSON the
 * viewer's API serves. Runs in a browser, a Worker or Node; no I/O of its own.
 *
 *     const session = new Session(memorySource(raw), { merge: 0.5, pair: 0.2 });
 *     revisionsJson(session); session.snapshotJson(sha); messagesJson(session, sha, { me });
 *     diffJson(session, a, b, ws); linesJson(session, a, b); session.history(sha, slug, i);
 */
import type { RawRevision, RemoteRef, Source } from "./session.js";

export { diffJson, linesJson, messagesJson, planJson, revisionsJson, type MessagesOptions, type RawPlan, type RawPlanAction } from "./api.js";
export { parseBlocks } from "./blocks.js";
export { changesOf, SNIPPET_CHARS, type Changes, type MessageChange, type Snippet } from "./changes.js";
export { DEFAULTS, Differ, summary, type Diff, type Message, type SnapThread, type Snapshot, type Thresholds } from "./diff.js";
export { applyEdit, EditError, editOps, messageBodies, type EditOp, type MessageOps } from "./edit.js";
export { hunks, treeDiff, type FilePatch } from "./lines.js";
export { messagePayload, type PayloadOptions } from "./payload.js";
export { detectRenames, type Rename } from "./renames.js";
export { renderText, segsText } from "./text.js";
export {
  commitKind,
  EMPTY_TREE,
  parseThreadFilename,
  revLabel,
  Session,
  WORKTREE,
  type RawRevision,
  type RemoteRef,
  type RemoteSync,
  type Revision,
  type SessionOptions,
  type Source,
  type Sync,
} from "./session.js";

/** A session's history held in memory: `revisions` newest first, `trees` sha → name → blob id, `blobs` id → text. */
export interface RawHistory {
  revisions: RawRevision[];
  trees: Record<string, Record<string, string>>;
  blobs: Record<string, string>;
  /** `Source.remotes`: the tracking refs; `staging`'s and `prod`'s trees are in `trees`. */
  remotes?: Record<string, RemoteRef>;
}

export function memorySource({ revisions, trees, blobs, remotes = {} }: RawHistory): Source {
  return {
    revisions: () => revisions,
    remotes: () => remotes,
    tree: (sha) => {
      const t = trees[sha];
      if (t === undefined) throw new Error(`no tree for ${sha}`);
      return t;
    },
    blob: (id) => {
      const text = blobs[id];
      if (text === undefined) throw new Error(`no blob ${id}`);
      return text;
    },
  };
}
