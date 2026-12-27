/**
 * `thrds ui`'s list page (`specs/done/viewer-editing.md`, Phase 4): where a session's viewer is and what API base a page
 * reads (`sessionHref`, `pageBase`), the filter, what each session's row draws, and what its tips say. The server's
 * listing is `tests/test_ui.py`'s (on `py`); the page itself is checked in a browser.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pageBase } from "../src/version-view/data";
import { when } from "../src/version-view/rail";
import {
  filterSessions,
  type Place,
  placeTip,
  SessionRow,
  sessionHref,
  type SessionSummary,
  type SessionThread,
  threadTip,
} from "../src/version-view/sessions";

// Rows' markup without `Tip`'s wrappers (its tips are `placeTip`'s and `threadTip`'s, checked below).
vi.mock("../src/version-view/render", async (orig) => ({ ...(await orig<object>()), Tip: ({ children }: { children: ReactNode }) => children }));

const NOW = 1_798_000_000;
const DM = "https://example.slack.com/archives/D1";

const session = (over: Partial<SessionSummary>): SessionSummary => ({
  path: "one",
  name: "one",
  kind: "slack",
  time: NOW - 7200,
  changed: NOW - 7200,
  edited: null,
  pushed: {},
  link: null,
  threads: [],
  doc: null,
  posted: null,
  error: null,
  ...over,
});

const thread = (over: Partial<SessionThread>): SessionThread => ({
  file: "01-a.md",
  slug: "a",
  state: "draft",
  changed: NOW - 7200,
  edited: null,
  places: [],
  ...over,
});

const staging = (over: Partial<Place> = {}): Place => ({ remote: "staging", role: "staging", where: "self-DM", url: `${DM}/p1`, pushed: NOW - 3600, ...over });

/** A row's markup, each logo's path elided. */
const row = (s: SessionSummary) => renderToStaticMarkup(<SessionRow s={s} />).replace(/ d="[^"]*"/g, ' d="…"');

const logo = (kind: string, label: string) =>
  `<svg class="tus-logo tus-logo-${kind}" viewBox="${{ slack: "0 0 448 512", discord: "0 0 640 512", capture: "0 0 496 512" }[kind]}" role="img" aria-label="${label}"><path d="…" fill="currentColor"></path></svg>`;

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
    session({ path: "hq/slck/launch", name: "launch", threads: [thread({ slug: "dns", places: [staging({ where: "#ops-review" })] })] }),
    session({ path: "voice/standup", name: "standup", kind: "capture", doc: "talk.md" }),
    session({ path: "hq/dscrd/notes", name: "notes", kind: "discord", doc: "post.md" }),
  ];
  const paths = (filter: string) => filterSessions(sessions, filter).map((s) => s.path);

  it("matches every word, in any case, against the path, kind, doc, and threads' slugs and places", () => {
    expect([paths(""), paths("HQ"), paths("hq dns"), paths("capture"), paths("post.md"), paths("#ops"), paths("hq talk")]).toEqual([
      ["hq/slck/launch", "voice/standup", "hq/dscrd/notes"],
      ["hq/slck/launch", "hq/dscrd/notes"],
      ["hq/slck/launch"],
      ["voice/standup"],
      ["hq/dscrd/notes"],
      ["hq/slck/launch"],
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

  it("a Slack session: its logo links where its threads are staged; each thread's state and places, linked", () => {
    const s = session({
      path: "hq/slck/launch",
      name: "launch",
      edited: NOW - 300,
      pushed: { staging: NOW - 3600, prod: NOW - 1800 },
      link: { url: DM, what: "your self-DM, where its threads are staged" },
      threads: [
        thread({
          slug: "alpha",
          state: "posted",
          places: [staging(), { remote: "prod", role: "prod", where: "#general", url: "https://example.slack.com/archives/C1/p2", pushed: NOW - 1800 }],
        }),
        thread({ slug: "beta", state: "ready", edited: NOW - 300, places: [staging({ url: null })] }),
        thread({ file: null, slug: "gamma", state: "dropped", changed: null }),
      ],
    });
    expect(row(s)).toEqual(
      '<li class="tus-row"><div class="tus-top"><span class="tus-dir">hq/slck/</span><a class="tus-name" href="/s/hq/slck/launch/">launch</a>' +
        `<a class="tus-logo-box" href="${DM}" target="_blank" rel="noreferrer">${logo("slack", "Slack")}</a>` +
        '<span class="tus-dirty">local edits</span><span class="tpv-spacer"></span>' +
        '<span class="tus-times"><span class="tus-when">edited 5m ago</span><span class="tus-when">pushed 30m ago</span></span></div>' +
        '<ul class="tus-threads">' +
        '<li class="tus-thread tus-posted"><span class="tus-slug">alpha</span><span class="tus-state">posted</span>' +
        `<a class="tus-place tus-place-staging" href="${DM}/p1" target="_blank" rel="noreferrer">self-DM ↗</a>` +
        '<a class="tus-place tus-place-prod" href="https://example.slack.com/archives/C1/p2" target="_blank" rel="noreferrer">#general ↗</a></li>' +
        '<li class="tus-thread tus-ready"><span class="tus-slug tus-slug-edited">beta</span><span class="tus-state">ready</span>' +
        '<span class="tus-place tus-place-staging">self-DM</span></li>' +
        '<li class="tus-thread tus-dropped"><span class="tus-slug">gamma</span><span class="tus-state">dropped</span></li>' +
        "</ul></li>",
    );
  });

  it("a one-doc session shows its doc, and whether it's posted where that's known; its logo links to its post or gist", () => {
    expect([
      row(session({ kind: "capture", doc: "talk.md", pushed: { gist: NOW - 7200 }, link: { url: "https://gist.github.com/abc", what: "the gist" } })),
      row(session({ kind: "discord", doc: "post.md", posted: false })),
    ]).toEqual([
      '<li class="tus-row"><div class="tus-top"><a class="tus-name" href="/s/one/">one</a>' +
        `<a class="tus-logo-box" href="https://gist.github.com/abc" target="_blank" rel="noreferrer">${logo("capture", "A capture (gist only)")}</a>` +
        '<span class="tpv-spacer"></span><span class="tus-times"><span class="tus-when">edited 2h ago</span><span class="tus-when">pushed 2h ago</span></span></div>' +
        '<div class="tus-doc">talk.md</div></li>',
      `<li class="tus-row"><div class="tus-top"><a class="tus-name" href="/s/one/">one</a><span class="tus-logo-box">${logo("discord", "Discord")}</span>` +
        '<span class="tpv-spacer"></span><span class="tus-times"><span class="tus-when">edited 2h ago</span></span></div>' +
        '<div class="tus-doc">post.md<span class="tus-state">not posted</span></div></li>',
    ]);
  });

  it("tips: where a place is and when it last got a push; when a thread's file changed", () => {
    expect([
      placeTip(staging()),
      placeTip(staging({ url: null, pushed: null })),
      placeTip({ remote: "prod", role: "prod", where: "#general", url: "u", pushed: NOW - 86400 }),
      threadTip(thread({})),
      threadTip(thread({ edited: NOW - 60 })),
      threadTip(thread({ changed: null })),
      threadTip(thread({ file: null, changed: null })),
    ]).toEqual([
      `Staging: your self-DM. Pushed 1h ago (${when(NOW - 3600)}).`,
      "Staging: your self-DM. (No link: thrds doesn't know the workspace's address.)",
      `Prod: #general. Pushed 1d ago (${when(NOW - 86400)}).`,
      `Last changed 2h ago (${when(NOW - 7200)}).`,
      `Edited 1m ago (${when(NOW - 60)}), not committed yet.`,
      "Not committed yet.",
      "No file: dropped.",
    ]);
  });

  it("a session that can't open says why, and links nowhere", () => {
    expect(row(session({ kind: null, time: null, changed: null, error: "no commits yet" }))).toEqual(
      '<li class="tus-row tus-broken"><div class="tus-top"><span class="tus-name">one</span><span class="tpv-spacer"></span><span class="tus-times"></span></div>' +
        '<div class="tus-error">no commits yet</div></li>',
    );
  });
});
