/**
 * The viewer's other ways to draw a revision (`?view`), beside `compact` (`render.tsx`'s word-level diff):
 *
 * - `slack`: as Slack's thread pane shows it: avatar, name and time, the OP, the reply count, then the replies, with
 *   consecutive messages from one sender grouped as Slack groups them.
 * - `source`: each message's Markdown as stored.
 * - `blocks`: the Block Kit `post` would send for each message (`/api/messages`' `payload`).
 *
 * They draw whole messages from `/api/messages/<sha>`, and mark changes per message, from the diff's alignment: in
 * `rendered` mode, the after side with removed messages left in place, faded; in `split`, both sides. In `rendered`,
 * the `slack` view's messages of the newest version can be edited (`edit.tsx`), previewed as Slack would draw them.
 */
import type { ReactNode } from "react";
import type { Block } from "../mrkdwn.js";
import { Avatar, BlockView, Emoji, Mrkdwn, type EmojiMap } from "../plan-view/slack.js";
import { messagePayload, revLabel } from "../versions/index.js";
import { splitReactions } from "../versions/reactions.js";
import { Editable, type Preview } from "./edit.js";
import { msgLabel, ThreadHead, Tip } from "./render.js";
import type { ItemOp, Messages, SnapMessage, SnapThread, SnapshotDiff, ThreadDiff, View } from "./types.js";

/** A session file's URL at a commit, through the server (`/api/blob`). */
export type Blob = (sha: string, file: string) => string;

/** One side's revision, with its emoji resolved: custom ones to their files' URLs, standard ones to characters. */
export interface SideData {
  m: Messages;
  emoji: EmojiMap;
}

export function sideData(m: Messages, blob: Blob): SideData {
  const custom = Object.entries(m.emoji).map(([name, file]) => [name, blob(m.sha, file)]);
  return { m, emoji: { ...m.unicode, ...Object.fromEntries(custom) } };
}

/** A message placed in a drawing: which side it's from, its index there, and its change. */
export interface Placed {
  msg: SnapMessage;
  side: "a" | "b";
  index: number;
  op: ItemOp;
  moved: boolean;
}

const threadAt = (data: SideData, file: string | undefined): SnapThread | undefined =>
  file === undefined ? undefined : data.m.threads.find((t) => t.file === file);

/**
 * A thread's messages for one drawing: `a` or `b` alone (split), or `both`: the after side, with each removed message
 * where it was.
 */
export function place(t: ThreadDiff, a: SideData, b: SideData, side: "a" | "b" | "both"): Placed[] {
  const ta = threadAt(a, t.before.file);
  const tb = threadAt(b, t.after.file);
  const out: Placed[] = [];
  for (const m of t.messages) {
    const moved = m.moved;
    if (side !== "a" && m.b !== null && tb?.messages[m.b]) out.push({ msg: tb.messages[m.b]!, side: "b", index: m.b, op: m.op, moved });
    else if (side !== "b" && m.a !== null && ta?.messages[m.a] && (side === "a" || m.b === null)) {
      out.push({ msg: ta.messages[m.a]!, side: "a", index: m.a, op: m.op, moved });
    }
  }
  return out;
}

/** A message's time, from its id on prod, else staging (`<remote>:<ts>`), as Slack shows it; none for a draft. */
export function msgTime(ids: string[]): string | null {
  const id = ids.find((i) => i.startsWith("prod:")) ?? ids.find((i) => i.startsWith("staging:"));
  if (id === undefined) return null;
  const ts = Number(id.slice(id.indexOf(":") + 1));
  return Number.isFinite(ts) ? new Date(ts * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;
}

/** The name a message shows under: its sender (`@alice` → `alice`, or a sender profile's name), else the session's. */
export const nameOf = (msg: SnapMessage, me: string | null): string => msg.sender?.replace(/^@/, "") ?? me ?? "you";

/** A payload's blocks with session images (relative `image_url`s) pointed at the server, at `sha`. */
export function localize(blocks: Record<string, unknown>[], sha: string, blob: Blob): Block[] {
  return blocks.map((b) => {
    const url = b["image_url"];
    return (b["type"] === "image" && typeof url === "string" && !/^https?:\/\//.test(url) ? { ...b, image_url: blob(sha, url) } : b) as Block;
  });
}

/** A message's body as Slack draws it: its payload's blocks, else its text; the Markdown, raw, without a payload. */
function SlackBody({ msg, sha, data, blob }: { msg: SnapMessage; sha: string; data: SideData; blob: Blob }): ReactNode {
  const p = msg.payload;
  if (p === null) return <pre className="tvx-src">{msg.md}</pre>;
  if (p.blocks && p.blocks.length > 0) {
    return (
      <>
        {localize(p.blocks, sha, blob).map((b, i) => (
          <BlockView key={i} block={b} emoji={data.emoji} />
        ))}
      </>
    );
  }
  return <Mrkdwn text={p.text} emoji={data.emoji} />;
}

const change = (p: Placed): true | undefined => p.op !== "same" || p.moved || undefined;

/** The editor's preview in the `slack` view: the draft's payload, drawn as a message's body is (`data`'s session and
 * emoji); the Markdown itself where the session isn't Slack's, and why where Slack would refuse it. */
export const slackPreview =
  (data: SideData, blob: Blob): Preview =>
  (md) => {
    if (data.m.platform !== "slack") return <pre className="tvx-src">{md}</pre>;
    let payload: SnapMessage["payload"];
    try {
      payload = messagePayload(splitReactions(md)[0]) as unknown as SnapMessage["payload"];
    } catch (e) {
      return <div className="tpv-error">{(e as Error).message}</div>;
    }
    const msg: SnapMessage = { md, sender: null, icon: null, ids: [], reactions: [], payload };
    return (
      <div className="tvs-text">
        <SlackBody msg={msg} sha={data.m.sha} data={data} blob={blob} />
      </div>
    );
  };

export function SlackMessage({ p, data, blob, grouped, removed }: { p: Placed; data: SideData; blob: Blob; grouped: boolean; removed: boolean }): ReactNode {
  const name = nameOf(p.msg, data.m.me);
  const time = msgTime(p.msg.ids);
  // The CLI's `[n]` (`push -n`, `promote -n`), on every message: Slack's grouping leaves a run from one sender with no
  // header between its messages, and a draft has no time to show in the gutter.
  const label = msgLabel(p.index);
  return (
    <div className={`tvs-msg${grouped ? " tvs-grouped" : ""}`} data-op={p.op} data-side={p.side} data-removed={removed || undefined} data-change={change(p)}>
      <div className="tvs-gutter">
        {grouped ? (
          <>
            <span className="tvs-index">{label}</span>
            {time !== null && <span className="tvs-time tvs-gutter-time">{time}</span>}
          </>
        ) : (
          <Avatar name={name} icon={p.msg.icon} emoji={data.emoji} />
        )}
      </div>
      <div className="tvs-content">
        {!grouped && (
          <div className="tvs-meta">
            <span className="tvs-name">{name}</span>
            {time !== null && <span className="tvs-time">{time}</span>}
            <span className="tvs-index">{label}</span>
          </div>
        )}
        <div className="tvs-text">
          <SlackBody msg={p.msg} sha={data.m.sha} data={data} blob={blob} />
        </div>
        {p.msg.reactions.length > 0 && (
          <div className="tvs-reactions">
            {p.msg.reactions.map((r) => (
              <Tip key={r} tip={`:${r}:`}>
                <span className="tvs-reaction">
                  <Emoji name={r.split("::")[0]!} emoji={data.emoji} />
                  <span className="tvs-reaction-count">1</span>
                </span>
              </Tip>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A thread as Slack's thread pane shows it: one side's messages (`a`, `b`), or the after side with removed messages
 * left in place, faded and not counted (`both`). A reply right after another from the same sender is grouped under it
 * (no avatar or name), as Slack groups messages posted moments apart, which is how `promote` posts them.
 */
export function SlackPane({
  items,
  side,
  target,
  a,
  b,
  blob,
  file,
}: {
  items: Placed[];
  side: "a" | "b" | "both";
  target: string | null | undefined;
  a: SideData;
  b: SideData;
  blob: Blob;
  /** The thread's file, where its messages can be edited (the newest version, `rendered`). */
  file?: string;
}): ReactNode {
  const data = (p: Placed) => (p.side === "a" ? a : b);
  const removed = (p: Placed) => side === "both" && p.side === "a";
  const [op, ...replies] = items;
  const count = replies.filter((r) => !removed(r)).length;
  const preview = slackPreview(b, blob);
  // Only the newest version's messages, as drawn (not a removed one left in place) can be edited.
  const editable = (p: Placed, msg: ReactNode) => (
    <Editable key={`${p.side}:${p.index}`} file={p.side === "b" ? file : undefined} index={p.index} preview={preview}>
      {msg}
    </Editable>
  );
  return (
    <div className="tvs-pane">
      <div className="tvs-head">
        <span className="tvs-title">Thread</span>
        <span className="tvs-channel">{target ?? "no channel yet"}</span>
      </div>
      <div className="tvs-body">
        {op && editable(op, <SlackMessage p={op} data={data(op)} blob={blob} grouped={false} removed={removed(op)} />)}
        {replies.length > 0 && (
          <div className="tvs-divider">
            <span>
              {count} {count === 1 ? "reply" : "replies"}
            </span>
          </div>
        )}
        {replies.map((p, i) => {
          const prev = replies[i - 1];
          const grouped = prev !== undefined && nameOf(prev.msg, data(prev).m.me) === nameOf(p.msg, data(p).m.me);
          return editable(p, <SlackMessage p={p} data={data(p)} blob={blob} grouped={grouped} removed={removed(p)} />);
        })}
      </div>
    </div>
  );
}

export function Card({ p, view }: { p: Placed; view: "source" | "blocks" }): ReactNode {
  const sender = p.msg.sender;
  return (
    <div className="tvx-card" data-op={p.op} data-side={p.side} data-change={change(p)}>
      <div className="tvx-card-head">
        {msgLabel(p.index)}
        {sender !== null && <b>{sender}</b>}
        {p.moved && <span>moved</span>}
      </div>
      {view === "source" ? (
        <pre className="tvx-src">{p.msg.md}</pre>
      ) : p.msg.payload === null ? (
        <div className="tpv-muted">No Slack payload: not a Slack session.</div>
      ) : (
        <pre className="tvx-json">{JSON.stringify(p.msg.payload, null, 2)}</pre>
      )}
    </div>
  );
}

export interface ViewsProps {
  d: SnapshotDiff;
  view: Exclude<View, "compact">;
  split: boolean;
  a: SideData;
  b: SideData;
  blob: Blob;
}

function ViewThread({ t, d, view, split, a, b, blob }: Omit<ViewsProps, "d"> & { d: SnapshotDiff; t: ThreadDiff }): ReactNode {
  let body: ReactNode;
  if (view === "slack") {
    body = split ? (
      <div className="tvs-split">
        <SlackPane items={place(t, a, b, "a")} side="a" target={t.before.target} a={a} b={b} blob={blob} />
        <SlackPane items={place(t, a, b, "b")} side="b" target={t.after.target} a={a} b={b} blob={blob} />
      </div>
    ) : (
      <SlackPane
        items={place(t, a, b, "both")}
        side="both"
        target={(t.op === "del" ? t.before : t.after).target}
        a={a}
        b={b}
        blob={blob}
        file={t.op === "del" ? undefined : t.after.file}
      />
    );
  } else if (split) {
    const pa = place(t, a, b, "a");
    const pb = place(t, a, b, "b");
    const row = (m: ThreadDiff["messages"][number], i: number) => {
      const left = m.a === null ? undefined : pa.find((p) => p.index === m.a);
      const right = m.b === null ? undefined : pb.find((p) => p.index === m.b);
      return (
        <div key={i} className="tvx-row" data-change={m.op !== "same" || m.moved || undefined}>
          {left ? <Card p={left} view={view} /> : <div className="tvv-split-empty" />}
          {right ? <Card p={right} view={view} /> : <div className="tvv-split-empty" />}
        </div>
      );
    };
    body = (
      <>
        <div className="tvv-split-head">
          <span>{revLabel(d.a)} (before)</span>
          <span>{revLabel(d.b)} (after)</span>
        </div>
        <div className="tvx-rows">{t.messages.map(row)}</div>
      </>
    );
  } else {
    body = (
      <div className="tvx-cards">
        {place(t, a, b, "both").map((p, i) => (
          <Card key={i} p={p} view={view} />
        ))}
      </div>
    );
  }
  return (
    <section id={`thread-${t.slug}`} className={`tvv-thread tvv-thread-${t.op} tvx-thread`}>
      <ThreadHead t={t} />
      {body}
    </section>
  );
}

/** Every thread in the diff, drawn in `view`. */
export function Views({ d, ...rest }: ViewsProps): ReactNode {
  return (
    <>
      {d.threads.map((t) => (
        <ViewThread key={`${t.slug}:${d.a}:${d.b}`} t={t} d={d} {...rest} />
      ))}
    </>
  );
}
