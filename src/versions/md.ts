/**
 * The thread Markdown format: `thrds.md`'s `parse_thread` (one `NN-slug.md`), `parse_doc` (a legacy `=== slug` doc)
 * and `serialize_thread`, with the same error messages (a snapshot shows a file that doesn't parse by its error).
 */
import { repr, reprList, strip } from "./py.js";

export interface SenderProfile {
  name: string | null;
  icon_url: string | null;
  icon_emoji: string | null;
}

export interface Frontmatter {
  channel: string | null;
  thread_ts: string | null;
  session_id: string | null;
  op_sender: string | null;
  senders: Record<string, SenderProfile>;
}

export interface DocMessage {
  content: string;
  author: string | null;
  sender: string | null;
}

export interface DocThread {
  messages: DocMessage[];
  slug: string | null;
}

export interface Doc {
  threads: DocThread[];
  preamble: string | null;
}

export const emptyFrontmatter = (senders: Record<string, SenderProfile> = {}): Frontmatter => ({
  channel: null,
  thread_ts: null,
  session_id: null,
  op_sender: null,
  senders,
});

const HEADER_RE = /^===(?:[ \t]+([a-zA-Z0-9_-]+))?[ \t]*$/;
export const REPLY_RE = /^\+\+\+(?:[ \t]+(?:@([a-zA-Z0-9._-]+)|as[ \t]+([a-zA-Z0-9_-]+)))?[ \t]*$/;
export const REPLY_DELIM_RE = /^\+\+\+([ \t][^\n]*)?$/;
const SENDER_KEY_RE = /^sender\.([a-zA-Z0-9_-]+)\.(name|avatar)$/;
const EMOJI_RE = /^:[a-zA-Z0-9_+-]+:$/;
const KNOWN_KEYS = ["channel", "thread_ts", "session_id", "op_sender"] as const;

const header = (line: string): [boolean, string | null] => {
  const m = HEADER_RE.exec(line);
  return m === null ? [false, null] : [true, m[1] ?? null];
};

function frontmatterBody(body: string): Frontmatter {
  const scalars: Record<string, string> = {};
  const senderFields: Record<string, Record<string, string>> = {};
  body.split("\n").forEach((line, i) => {
    const stripped = strip(line);
    if (!stripped || stripped.startsWith("#")) return;
    if (!stripped.includes(":")) throw new Error(`Malformed frontmatter line ${i}: ${repr(line)}`);
    const at = stripped.indexOf(":");
    const k = strip(stripped.slice(0, at));
    const v = strip(stripped.slice(at + 1));
    const sm = SENDER_KEY_RE.exec(k);
    if (sm) (senderFields[sm[1]!] ??= {})[sm[2]!] = v;
    else scalars[k] = v;
  });
  const unknown = Object.keys(scalars).filter((k) => !(KNOWN_KEYS as readonly string[]).includes(k));
  if (unknown.length) throw new Error(`Unknown frontmatter keys: ${reprList(unknown.sort())}`);
  const senders: Record<string, SenderProfile> = {};
  for (const [name, fields] of Object.entries(senderFields)) {
    const avatar = fields.avatar;
    senders[name] = {
      name: fields.name ?? null,
      icon_url: avatar !== undefined && !EMOJI_RE.test(avatar) ? avatar : null,
      icon_emoji: avatar !== undefined && EMOJI_RE.test(avatar) ? avatar : null,
    };
  }
  return { ...emptyFrontmatter(senders), ...scalars };
}

function validateSenderRefs(threads: DocThread[], fm: Frontmatter, opSender: boolean): void {
  const refs: string[] = [];
  if (opSender && fm.op_sender !== null) refs.push(fm.op_sender);
  for (const t of threads) for (const m of t.messages) if (m.sender !== null) refs.push(m.sender);
  const undefinedRefs = [...new Set(refs.filter((r) => !Object.hasOwn(fm.senders, r)))].sort();
  if (undefinedRefs.length) {
    throw new Error(
      `Undefined sender ref(s): ${reprList(undefinedRefs)}; declare via \`sender.<name>.name\` / ` +
        "`sender.<name>.avatar` frontmatter keys",
    );
  }
}

/** Frontmatter at the top of `lines`: `[frontmatter, index after it]`. */
export function leadingFrontmatter(lines: string[]): [Frontmatter, number] {
  if (lines.length && strip(lines[0]!) === "---") {
    let end = -1;
    for (let j = 1; j < lines.length; j++) {
      if (strip(lines[j]!) === "---") {
        end = j;
        break;
      }
    }
    if (end < 0) throw new Error("Frontmatter opened with `---` but no closing delimiter found");
    return [frontmatterBody(lines.slice(1, end).join("\n")), end + 1];
  }
  return [emptyFrontmatter(), 0];
}

function splitMessages(lines: string[], label: string | null): DocMessage[] {
  let current: string[] = [];
  let author: string | null = null;
  let sender: string | null = null;
  const messages: DocMessage[] = [];
  for (const line of lines) {
    if (REPLY_DELIM_RE.test(line)) {
      const m = REPLY_RE.exec(line);
      if (m === null) {
        throw new Error(
          `Thread ${repr(label)}: malformed reply delimiter ${repr(line)} — use \`+++\`, ` +
            "`+++ @author` (foreign), or `+++ as <sender>` (custom sender)",
        );
      }
      messages.push({ content: strip(current.join("\n")), author, sender });
      current = [];
      author = m[1] ?? null;
      sender = m[2] ?? null;
      continue;
    }
    current.push(line);
  }
  messages.push({ content: strip(current.join("\n")), author, sender });
  if (!messages[0]!.content) throw new Error(`Thread ${repr(label)}: OP (first message) is empty`);
  messages.slice(1).forEach((m, j) => {
    if (!m.content) throw new Error(`Thread ${repr(label)}: reply ${j + 1} is empty`);
  });
  return messages;
}

/** `parse_doc(text)`: a legacy doc's threads and frontmatter. */
export function parseDoc(text: string): { doc: Doc; frontmatter: Frontmatter } {
  const lines = text.split("\n");
  const [frontmatter, start] = leadingFrontmatter(lines);
  let i = start;
  while (i < lines.length && !strip(lines[i]!)) i++;
  const preambleLines: string[] = [];
  while (i < lines.length && !header(lines[i]!)[0]) preambleLines.push(lines[i++]!);
  const preamble = strip(preambleLines.join("\n")) || null;
  const threads: DocThread[] = [];
  const seen = new Set<string>();
  while (i < lines.length) {
    const [isHeader, slug] = header(lines[i]!);
    if (!isHeader) throw new Error(`Expected \`===\` thread header at line ${i}, got: ${repr(lines[i])}`);
    if (slug !== null) {
      if (seen.has(slug)) throw new Error(`Duplicate thread slug: ${repr(slug)}`);
      seen.add(slug);
    }
    i++;
    const from = i;
    while (i < lines.length && !header(lines[i]!)[0]) i++;
    threads.push({ messages: splitMessages(lines.slice(from, i), slug), slug });
  }
  if (frontmatter.op_sender !== null) {
    throw new Error(
      "`op_sender` is only supported in per-thread files, not multi-thread docs " +
        "(which OP would it name?); annotate replies with `+++ as <sender>` instead",
    );
  }
  validateSenderRefs(threads, frontmatter, false);
  return { doc: { threads, preamble }, frontmatter };
}

/** `parse_thread(text, slug)`: one thread file. */
export function parseThread(text: string, slug: string | null = null): { thread: DocThread; frontmatter: Frontmatter } {
  const lines = text.split("\n");
  const [frontmatter, start] = leadingFrontmatter(lines);
  let i = start;
  while (i < lines.length && !strip(lines[i]!)) i++;
  const body = lines.slice(i);
  body.forEach((line, n) => {
    if (header(line)[0]) {
      throw new Error(
        `Thread ${repr(slug)}: unexpected \`===\` at line ${i + n}: one file is one thread; ` +
          "`===` (multi-thread-per-file) was retired — split into `NN-slug.md` files " +
          "via `thrds slack migrate`",
      );
    }
  });
  const thread = { messages: splitMessages(body, slug), slug };
  validateSenderRefs([thread], frontmatter, true);
  return { thread, frontmatter };
}

function renderFrontmatter(fm: Frontmatter | null): string[] {
  if (fm === null) return [];
  const lines = KNOWN_KEYS.filter((k) => fm[k] !== null).map((k) => `${k}: ${fm[k]}`);
  for (const name of Object.keys(fm.senders).sort()) {
    const p = fm.senders[name]!;
    if (p.name !== null) lines.push(`sender.${name}.name: ${p.name}`);
    const avatar = p.icon_url !== null ? p.icon_url : p.icon_emoji;
    if (avatar !== null) lines.push(`sender.${name}.avatar: ${avatar}`);
  }
  return lines.length ? [`---\n${lines.join("\n")}\n---`] : [];
}

const replyDelim = (m: DocMessage): string => (m.author ? `+++ @${m.author}` : m.sender ? `+++ as ${m.sender}` : "+++");

/** `serialize_thread(thread, frontmatter)`: canonical per-thread Markdown. */
export function serializeThread(thread: DocThread, fm: Frontmatter | null = null): string {
  const parts = renderFrontmatter(fm);
  thread.messages.forEach((m, i) => {
    if (i > 0) parts.push(replyDelim(m));
    else if (m.author !== null || m.sender !== null) {
      throw new Error(
        `Thread ${repr(thread.slug)}: OP author/sender must be None (top-level = ours; ` +
          `OP sender lives in frontmatter \`op_sender\`), got author=${repr(m.author)} sender=${repr(m.sender)}`,
      );
    }
    parts.push(strip(m.content));
  });
  return parts.join("\n\n") + "\n";
}
