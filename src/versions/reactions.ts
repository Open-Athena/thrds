/** A message's trailing reactions line (`thrds.reactions.split`). */
import { demojize } from "./emoji.js";
import { rstrip, split, strip } from "./py.js";

const LINE = /^[ \t]*<!--[ \t]*reactions:([^\n]*?)-->[ \t]*$/;
const NAME = /^[a-z0-9_+'-]+(?:::skin-tone-[2-6])?$/;

function name(token: string): string {
  let t = strip(token, ":");
  if (!NAME.test(t)) {
    const alias = demojize(token);
    if (alias !== undefined) t = alias;
  }
  if (!NAME.test(t)) throw new Error(`reactions: ${JSON.stringify(token)} is not an emoji or a Slack emoji name`);
  return t;
}

/** Whether `line` is a reactions line (`<!-- reactions: … -->`), whatever it lists. */
export const isReactionsLine = (line: string): boolean => LINE.test(line);

/** `(body, names)`: `content` without its trailing reactions line and the names it lists (`null` without one).
 * Throws on a name that isn't one. */
export function splitReactions(content: string): [string, string[] | null] {
  const lines = rstrip(content).split("\n");
  const m = LINE.exec(lines[lines.length - 1]!);
  if (m === null) return [content, null];
  const names = split(m[1]!).map(name);
  return [rstrip(lines.slice(0, -1).join("\n")), names];
}
