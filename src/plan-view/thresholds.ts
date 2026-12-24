/**
 * The diff thresholds the version viewer and `PlanView` offer, their choices and defaults. Kept apart from the engine
 * (`versions/diff.ts`, whose `DEFAULTS.pair` this matches) so `PlanView`'s main chunk can show them without it.
 */

/** An edited line whose old and new words are at least this similar draws as one line (`MergeAt`). */
export const MERGE_DEFAULT = 0.7;
/** A removed line and an added one at least this similar get their changed words marked (the engine's `pair`). */
export const PAIR_DEFAULT = 0.2;
/** `merge` choices: percent, or `never` (an edited line always shows old above new). */
export const MERGES = ["50", "60", "70", "80", "90", "never"];
/** `pair` choices, percent; 50 pairs nothing an edit wouldn't already. */
export const PAIRS = ["10", "20", "30", "40", "50"];

export const pct = (x: number): string => (x === Infinity ? "never" : String(Math.round(x * 100)));
/** A `merge` choice as `MergeAt` takes it: a ratio, or `Infinity` for never. */
export const mergeAt = (v: string): number => (v === "never" ? Infinity : Number(v) / 100);

export const MERGE_TIP = "An edited line whose old and new words are at least this similar draws as one line, removed words struck through; below it, old above new. One column only.";
export const PAIR_TIP = "A removed line and an added one at least this similar get their changed words highlighted; below it, each is all red or all green.";
