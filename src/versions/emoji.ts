/**
 * Standard emoji by name and back, from Python's `emoji` library's tables (`scripts/emoji_data.py`), so names resolve
 * exactly as `thrds.versions` resolves them.
 */
import data from "./emoji-data.json";

const EMOJIZE: Record<string, string> = data.emojize;
const DEMOJIZE: Record<string, string> = data.demojize;

/** `emoji.emojize(':name:', language='alias')` when it knows `name`, else `undefined`. */
export const emojize = (name: string): string | undefined => (Object.hasOwn(EMOJIZE, name) ? EMOJIZE[name] : undefined);

/** `emoji.demojize(c, language='alias')`'s name for character `c`, when it's one a reactions line accepts. */
export const demojize = (c: string): string | undefined => (Object.hasOwn(DEMOJIZE, c) ? DEMOJIZE[c] : undefined);
