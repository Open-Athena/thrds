/**
 * `thrds ui`'s list page (`specs/done/viewer-editing.md`, Phase 4): where a session's viewer is and what API base a page
 * reads (`sessionHref`, `pageBase`), the filter, and what each session's row draws. The server's listing is
 * `tests/test_ui.py`'s (on `py`); the page itself is checked in a browser.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pageBase } from "../src/version-view/data";
import { filterSessions, SessionRow, sessionHref, type SessionSummary } from "../src/version-view/sessions";

const NOW = 1_798_000_000;

const session = (over: Partial<SessionSummary>): SessionSummary => ({
  path: "one",
  name: "one",
  kind: "slack",
  time: NOW - 7200,
  edited: null,
  threads: [],
  doc: null,
  posted: null,
  error: null,
  ...over,
});

/** A row's markup, without the spans `Tip` wraps its targets in. */
const row = (s: SessionSummary) =>
  renderToStaticMarkup(<SessionRow s={s} />).replace(/<span>(<(span|a)[^>]*>[^<]*<\/\2>)<\/span>/g, "$1");

describe("addresses", () => {
  it("a viewer page reads the API at its own directory", () => {
    expect(["/", "/index.html", "/s/team/one/", "/s/team/one/deep", "/s/a%20b/"].map(pageBase)).toEqual([
      "",
      "",
      "/s/team/one",
      "/s/team/one",
      "/s/a%20b",
    ]);
  });

  it("a session's viewer is under /s/, each segment encoded", () => {
    expect([sessionHref("one"), sessionHref("team/a b"), sessionHref("x/#1")]).toEqual(["/s/one/", "/s/team/a%20b/", "/s/x/%231/"]);
  });
});

describe("the filter", () => {
  const sessions = [
    session({ path: "hq/slck/launch", name: "launch", threads: [{ file: "01-dns.md", slug: "dns", state: "draft", staged: [], url: null }] }),
    session({ path: "voice/standup", name: "standup", kind: "capture", doc: "talk.md" }),
    session({ path: "hq/dscrd/notes", name: "notes", kind: "discord", doc: "post.md" }),
  ];
  const paths = (filter: string) => filterSessions(sessions, filter).map((s) => s.path);

  it("matches every word, in any case, against the path, kind, doc and thread slugs", () => {
    expect([paths(""), paths("HQ"), paths("hq dns"), paths("capture"), paths("post.md"), paths("hq talk")]).toEqual([
      ["hq/slck/launch", "voice/standup", "hq/dscrd/notes"],
      ["hq/slck/launch", "hq/dscrd/notes"],
      ["hq/slck/launch"],
      ["voice/standup"],
      ["hq/dscrd/notes"],
      [],
    ]);
  });
});

describe("a session's row", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW * 1000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a Slack session: its threads' states, where they're staged, and a link where posted; local edits count as activity", () => {
    const s = session({
      path: "hq/slck/launch",
      name: "launch",
      edited: NOW - 300,
      threads: [
        { file: "01-alpha.md", slug: "alpha", state: "posted", staged: [], url: "https://example.slack.com/archives/C1/p1" },
        { file: "02-beta.md", slug: "beta", state: "ready", staged: ["staging"], url: null },
        { file: null, slug: "gamma", state: "dropped", staged: [], url: null },
      ],
    });
    expect(row(s)).toEqual(
      '<li class="tus-row"><div class="tus-top"><span class="tus-dir">hq/slck/</span><a class="tus-name" href="/s/hq/slck/launch/">launch</a>' +
        '<span class="tus-kind tus-kind-slack">slack</span><span class="tus-dirty">local edits</span><span class="tpv-spacer"></span><span class="tus-when">5m ago</span></div>' +
        '<ul class="tus-threads">' +
        '<li class="tus-thread tus-posted"><span class="tus-slug">alpha</span><span class="tus-state">posted</span><a class="tus-out" href="https://example.slack.com/archives/C1/p1" target="_blank" rel="noreferrer">↗</a></li>' +
        '<li class="tus-thread tus-ready"><span class="tus-slug">beta</span><span class="tus-state">ready</span><span class="tus-staged">staged</span></li>' +
        '<li class="tus-thread tus-dropped"><span class="tus-slug">gamma</span><span class="tus-state">dropped</span></li>' +
        "</ul></li>",
    );
  });

  it("a one-doc session shows its doc, and whether it's posted where that's known", () => {
    expect([
      row(session({ kind: "capture", doc: "talk.md" })),
      row(session({ kind: "discord", doc: "post.md", posted: false })),
    ]).toEqual([
      '<li class="tus-row"><div class="tus-top"><a class="tus-name" href="/s/one/">one</a><span class="tus-kind tus-kind-capture">capture</span><span class="tpv-spacer"></span><span class="tus-when">2h ago</span></div>' +
        '<div class="tus-doc">talk.md</div></li>',
      '<li class="tus-row"><div class="tus-top"><a class="tus-name" href="/s/one/">one</a><span class="tus-kind tus-kind-discord">discord</span><span class="tpv-spacer"></span><span class="tus-when">2h ago</span></div>' +
        '<div class="tus-doc">post.md<span class="tus-state">not posted</span></div></li>',
    ]);
  });

  it("a session that can't open says why, and links nowhere", () => {
    expect(row(session({ kind: null, time: null, error: "no commits yet" }))).toEqual(
      '<li class="tus-row tus-broken"><div class="tus-top"><span class="tus-name">one</span><span class="tpv-spacer"></span></div>' +
        '<div class="tus-error">no commits yet</div></li>',
    );
  });
});
