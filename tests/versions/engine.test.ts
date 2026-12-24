/**
 * Whole sessions' outputs: for each session in `tests/fixtures/versions-engine/`, every response the viewer asks for
 * (and `slck versions diff`'s text) equals the recorded one. The recordings came from the Python engine
 * (`thrds.versions`) until the diff became TS-only (2026-12-22), so they hold the port to it; after a deliberate change,
 * `scripts/update-engine-fixtures.mjs` re-records them. `spec.test.ts` says what each rule does.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diffJson, linesJson, memorySource, messagesJson, renderText, revisionsJson, Session, type RawRevision, type Source, type Thresholds } from "../../src/versions/index.js";

interface Fixture {
  session: string;
  docHint: string | null;
  raw: { revisions: RawRevision[]; trees: Record<string, Record<string, string>>; blobs: Record<string, string> };
  out: {
    timeline: unknown[];
    snapshots: Record<string, unknown>;
    messages: Record<string, Record<string, unknown>>;
    diffs: { a: string | null; b: string; ws: boolean; diff: unknown; text: string; full: string }[];
    lines: { a: string | null; b: string; files: unknown[] }[];
    history: { sha: string; slug: string; i: number; versions: unknown }[];
    thresholds: { options: Partial<Thresholds>; diffs: { b: string; diff: unknown }[] }[];
  };
}

const DIR = join(__dirname, "..", "fixtures", "versions-engine");
const fixtures: Fixture[] = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(DIR, f), "utf8")) as Fixture);

const source = ({ raw }: Fixture): Source => memorySource(raw);

/** Round-trip through JSON, as the server's response does: drops `undefined`s. */
const json = (o: unknown): unknown => JSON.parse(JSON.stringify(o));

const errorOf = (f: () => unknown): unknown => {
  try {
    return f();
  } catch (e) {
    return { error: (e as Error).message };
  }
};

describe.each(fixtures.map((f) => [f.session, f] as const))("%s", (_, fx) => {
  const session = new Session(source(fx), { docHint: fx.docHint });
  const shas = fx.raw.revisions.map((r) => r.sha);

  it("revisions", () => {
    expect(json(revisionsJson(session))).toEqual({ revisions: fx.out.timeline, users: {}, gist: null, sync: { gist: null, remotes: [] } });
  });

  it.each(shas)("snapshot %s", (sha) => {
    expect(json(session.snapshotJson(sha))).toEqual(fx.out.snapshots[sha]);
  });

  it.each(shas)("messages %s", (sha) => {
    const expected = fx.out.messages[sha]!;
    expect(json(messagesJson(session, sha, { me: expected.me as string }))).toEqual(expected);
  });

  it.each(fx.out.diffs.map((d) => [`${d.a?.slice(0, 7) ?? "parent"}..${d.b.slice(0, 7)}${d.ws ? " ws" : ""}`, d] as const))("diff %s", (_, d) => {
    expect(json(diffJson(session, d.a, d.b, d.ws))).toEqual(d.diff);
  });

  it.each(fx.out.diffs.map((d) => [`${d.a?.slice(0, 7) ?? "parent"}..${d.b.slice(0, 7)}${d.ws ? " ws" : ""}`, d] as const))("text %s", (_, d) => {
    const diff = diffJson(session, d.a, d.b, d.ws);
    expect([renderText(diff), renderText(diff, true)]).toEqual([d.text, d.full]);
  });

  it.each(fx.out.lines.map((l) => [`${l.a?.slice(0, 7) ?? "parent"}..${l.b.slice(0, 7)}`, l] as const))("lines %s", (_, l) => {
    expect(linesJson(session, l.a, l.b)).toEqual({ files: l.files });
  });

  it.each(fx.out.history.map((h) => [`${h.sha.slice(0, 7)} ${h.slug}[${h.i}]`, h] as const))("history %s", (_, h) => {
    expect(json(errorOf(() => session.history(h.sha, h.slug, h.i)))).toEqual(h.versions);
  });

  describe.each(fx.out.thresholds.map((t) => [JSON.stringify(t.options), t] as const))("thresholds %s", (_, t) => {
    const tuned = new Session(source(fx), { docHint: fx.docHint, ...t.options });
    it.each(t.diffs.map((d) => [d.b.slice(0, 7), d] as const))("diff %s", (_, d) => {
      expect(json(tuned.diff(null, d.b))).toEqual(d.diff);
    });
  });
});
