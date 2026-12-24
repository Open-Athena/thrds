/**
 * Sessions built in memory, for tests: `history(commits)` is a `RawHistory` (`memorySource`'s input) with one
 * revision per commit, oldest first in `commits`, each changing the files it names (`null` removes one); `worktree`
 * adds the working tree (`WORKTREE`) over the last; `remotes` the tracking refs, each at a commit (its index) or a
 * snapshot of its own (`remoteSha(name)`, holding just the files given), as `refs/remotes/<name>` is. `draftSession` is a Slack draft's life: created, pushed to staging,
 * edited, pushed again, pulled back with others' changes, and a stray space left in the working tree.
 */
import { WORKTREE, type RawHistory } from "../../src/versions/index.js";

export interface Commit {
  message: string;
  files: Record<string, string | null>;
  refs?: string[];
}

export const T0 = 1796083200;
const HOUR = 3600;

/** A fake sha, 40 hex digits: commit `i`'s. */
export const shaOf = (i: number): string => (i + 1).toString(16).padStart(2, "0").repeat(20);

/** A tracking remote's snapshot commit, outside the history. */
export const remoteSha = (name: string): string => `${name}-snapshot`;

export function history(
  commits: Commit[],
  worktree?: Record<string, string | null>,
  remotes: Record<string, number | Record<string, string>> = {},
): RawHistory {
  const blobs: Record<string, string> = {};
  const ids = new Map<string, string>();
  const blob = (text: string): string => {
    let id = ids.get(text);
    if (id === undefined) {
      id = `blob${ids.size}`;
      ids.set(text, id);
      blobs[id] = text;
    }
    return id;
  };
  const apply = (tree: Record<string, string>, files: Record<string, string | null>) => {
    const out = { ...tree };
    for (const [f, text] of Object.entries(files)) {
      if (text === null) delete out[f];
      else out[f] = blob(text);
    }
    return out;
  };
  const trees: Record<string, Record<string, string>> = {};
  const revisions: RawHistory["revisions"] = [];
  let tree: Record<string, string> = {};
  commits.forEach((c, i) => {
    tree = apply(tree, c.files);
    trees[shaOf(i)] = tree;
    revisions.unshift({ sha: shaOf(i), parent: i === 0 ? null : shaOf(i - 1), time: T0 + i * HOUR, author: "Test", message: c.message, refs: c.refs ?? [] });
  });
  if (worktree !== undefined) {
    trees[WORKTREE] = apply(tree, worktree);
    revisions.unshift({ sha: WORKTREE, parent: shaOf(commits.length - 1), time: T0 + commits.length * HOUR, author: "Test", message: "uncommitted changes", refs: [], stamp: "s1" });
  }
  const tips: NonNullable<RawHistory["remotes"]> = {};
  for (const [name, at] of Object.entries(remotes)) {
    if (typeof at === "number") tips[name] = { sha: shaOf(at), time: T0 + at * HOUR };
    else {
      trees[remoteSha(name)] = apply({}, at);
      tips[name] = { sha: remoteSha(name), time: T0 + (commits.length - 1) * HOUR };
    }
  }
  return { revisions, trees, blobs, remotes: tips };
}

const yml = (threads: Record<string, unknown>): string =>
  JSON.stringify({ session_id: "sid", platform: "slack", staging_channel: "D0SELF", gist_id: "gid", threads }, null, 1) + "\n";
const staged = (state: string | null, ts: string[]) => ({ digest: { ...(state === null ? {} : { state }), remotes: { staging: { ts: ts[0], msg_ts: ts } } } });

const DOC_V1 = "Weekly usage: 1,234 GPU-hours across 56 jobs.\n\n+++\n\nTraining ran 900 GPU-h.\n\n+++\n\nEval ran 334 GPU-h.\n";
export const DOC_V2 =
  "Weekly usage: 1,345 GPU-hours across 57 jobs.\n\n+++\n\nTraining ran 950 GPU-h, most of it on the new queue.\n\n+++\n\nEval ran 334 GPU-h.\n\n+++\n\nSweeps ran 61 GPU-h.\n";
/** Slack's side, read back: reply [2] rewritten there, and someone's reply after ours. */
const DOC_V3 =
  "Weekly usage: 1,345 GPU-hours across 57 jobs.\n\n+++\n\nTraining ran 950 GPU-h, most of it on the new queue.\n\n+++\n\nEval: 334 GPU-h, all on the shared pool this week.\n\n+++\n\nSweeps ran 61 GPU-h.\n\n+++\n\nThanks, this is useful.\n";

export const draftCommits: Commit[] = [
  { message: "thrds: init digest", files: { "thrds.yml": yml({}) } },
  { message: "draft the weekly digest", files: { "01-digest.md": DOC_V1 } },
  { message: "thrds.yml: digest is a draft", files: { "thrds.yml": yml({ digest: { state: "draft" } }) } },
  { message: "thrds: push staging", files: { "thrds.yml": yml(staged("draft", ["1.0", "1.1", "1.2"])) } },
  { message: "tighten the numbers, add sweeps", files: { "01-digest.md": DOC_V2 } },
  { message: "thrds: push staging", files: { "thrds.yml": yml(staged("draft", ["1.0", "1.1", "1.2", "1.3"])) }, refs: ["g/main"] },
  {
    message: "thrds: pull staging",
    files: { "01-digest.md": DOC_V3, "thrds.yml": yml(staged("draft", ["1.0", "1.1", "1.2", "1.3", "1.4"])) },
    refs: ["HEAD", "staging", "upstream"],
  },
];

/** The working tree: a doubled space, a change only with whitespace counted. */
export const draftWorktree = { "01-digest.md": DOC_V3.replace("Thanks, this", "Thanks,  this") };

export const draftSession = (): RawHistory => history(draftCommits, draftWorktree);
