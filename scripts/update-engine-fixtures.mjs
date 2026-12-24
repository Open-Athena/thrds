// Recompute the engine fixtures' outputs (`tests/fixtures/versions-engine/*.json`'s `out`, and the message diffs in
// `tests/fixtures/versions-fuzz.json`) with the engine itself, for when its behavior changes on purpose: run `pnpm
// build` first, then this, and review the fixtures' diff. The fuzz file's hunks and renames are git's output, an
// outside oracle, and stay as recorded.
//
// The fixtures were generated from the Python engine (`thrds.versions`) until the diff became TS-only (2026-12-22),
// so they began as a parity check; since then they're goldens. Each recorded case (revision pairs, messages, history
// lookups, threshold settings) is recomputed as is; new cases go in by hand, `raw` included.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULTS, Differ, diffJson, linesJson, memorySource, messagesJson, parseBlocks, renderText, revisionsJson, Session } from "../dist/versions.js";

const DIR = "tests/fixtures/versions-engine";

for (const f of readdirSync(DIR).filter((f) => f.endsWith(".json")).sort()) {
  const path = join(DIR, f);
  const fx = JSON.parse(readFileSync(path, "utf8"));
  const session = new Session(memorySource(fx.raw), { docHint: fx.docHint });
  const out = fx.out;
  out.timeline = revisionsJson(session).revisions;
  for (const sha of Object.keys(out.snapshots)) out.snapshots[sha] = session.snapshotJson(sha);
  for (const [sha, m] of Object.entries(out.messages)) out.messages[sha] = messagesJson(session, sha, { me: m.me });
  for (const d of out.diffs) {
    d.diff = diffJson(session, d.a, d.b, d.ws);
    d.text = renderText(d.diff);
    d.full = renderText(d.diff, true);
  }
  for (const l of out.lines) l.files = linesJson(session, l.a, l.b).files;
  for (const h of out.history) {
    try {
      h.versions = session.history(h.sha, h.slug, h.i);
    } catch (e) {
      h.versions = { error: e.message };
    }
  }
  for (const t of out.thresholds) {
    const tuned = new Session(memorySource(fx.raw), { docHint: fx.docHint, ...t.options });
    for (const d of t.diffs) d.diff = tuned.diff(null, d.b);
  }
  writeFileSync(path, JSON.stringify(fx, null, 1) + "\n");
  console.error(`wrote ${path}`);
}

const FUZZ = "tests/fixtures/versions-fuzz.json";
const fuzz = JSON.parse(readFileSync(FUZZ, "utf8"));
const message = (md) => ({ md, blocks: parseBlocks(md), sender: null, icon: null, ids: [] });
for (const m of fuzz.messages) {
  m.diff = JSON.parse(JSON.stringify(new Differ({ ...DEFAULTS, ...m.options }).messageDiff(message(m.a), message(m.b), m.ws)));
}
writeFileSync(FUZZ, JSON.stringify(fuzz) + "\n");
console.error(`wrote ${FUZZ}`);
