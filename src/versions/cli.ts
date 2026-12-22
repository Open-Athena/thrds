/**
 * The versions engine as a command, for `slck versions log` / `diff` (and the Python suite's payload check): the Python
 * package vendors its bundle (`dist/versions/engine.mjs`, from `scripts/build-versions.mjs`) and runs it through
 * `node`, with the session's raw history (`/api/raw`'s JSON: revisions, trees, blobs, `docHint`, `me`) on stdin.
 *
 *   engine.mjs timeline                               the timeline, as JSON
 *   engine.mjs diff [--ws] [--text [--full]] [A] B    A..B as JSON, or as text (`renderText`); A defaults to B's parent
 *   engine.mjs messages SHA                           each message at SHA, with the Slack payload the viewer draws
 *
 * Revisions are full shas (the caller resolves names). Errors go to stderr, with exit status 1.
 */
import { diffJson, memorySource, messagesJson, renderText, revisionsJson, Session, type RawHistory } from "./index.js";

async function stdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function usage(msg: string): never {
  throw new Error(`${msg}\nusage: engine.mjs timeline | diff [--ws] [--text [--full]] [A] B | messages SHA`);
}

async function main(argv: string[]): Promise<string> {
  const [cmd, ...rest] = argv;
  if (cmd !== "timeline" && cmd !== "diff" && cmd !== "messages") usage(cmd === undefined ? "no command" : `unknown command: ${cmd}`);
  const flags = new Set(rest.filter((a) => a.startsWith("--")));
  const revs = rest.filter((a) => !a.startsWith("--"));
  for (const f of flags) if (!["--ws", "--text", "--full"].includes(f)) usage(`unknown option: ${f}`);
  const raw = JSON.parse(await stdin()) as RawHistory & { docHint?: string | null; me?: string | null };
  const session = new Session(memorySource(raw), { docHint: raw.docHint ?? null });
  if (cmd === "timeline") {
    if (revs.length || flags.size) usage("timeline takes no arguments");
    return JSON.stringify(revisionsJson(session).revisions, null, 2) + "\n";
  }
  if (cmd === "messages") {
    if (revs.length !== 1 || flags.size) usage("messages takes one revision");
    return JSON.stringify(messagesJson(session, revs[0]!, { me: raw.me ?? null }), null, 2) + "\n";
  }
  if (revs.length < 1 || revs.length > 2) usage("diff takes one or two revisions");
  const b = revs[revs.length - 1]!;
  const a = revs.length === 2 ? revs[0]! : null;
  const d = diffJson(session, a, b, flags.has("--ws"));
  if (flags.has("--text")) return renderText(d, flags.has("--full"));
  if (flags.has("--full")) usage("--full needs --text");
  return JSON.stringify(d, null, 2) + "\n";
}

main(process.argv.slice(2)).then(
  (out) => process.stdout.write(out),
  (e: Error) => {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  },
);
