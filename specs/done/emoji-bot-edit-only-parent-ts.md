# Edit-only parent: a stored record for another ts wins over the given `ts`

From emoji-bot (`Open-Athena/emoji-bot`), while moving its digest onto `syncSlots` (`specs/done/adopt-thrds-toolkit.md` there). Found against `ts-dist` `568f4c5` (`0.2.0-dist.d9c25af`).

## Case

`upsert(client, store, key, msg, { ts })` (and `syncSlots` with `parent: { ts, msg }`) promises to edit the message `ts` and never post. If the store already has a `parent` record for that key with a **different** ts (the caller re-pointed the key, e.g. a pinned leaderboard re-made by hand and the config's ts updated), `reconcile` edits the stored ts, not the given one, and the result still reports the given ts:

```ts
import { memoryStore, upsert } from '@open-athena/thrds'
import { fakeChannel } from '@open-athena/thrds/testing'

const slack = fakeChannel({ messages: [{ ts: '1.0', text: 'old pin', bot_id: 'B_BOT' }, { ts: '2.0', text: 'new pin', bot_id: 'B_BOT' }] })
const store = memoryStore({ leaderboard: { parent: { ts: '1.0', hash: 'x' }, slots: {} } })
const r = await upsert(slack.client, store, 'leaderboard', 'counts', { ts: '2.0' })
// r: { status: 'synced', ts: '2.0', action: 'EDIT' }
// chat.update went to '1.0'; the stored parent stays { ts: '1.0', … }
```

Cause: `pass` calls `reconcile(…, state.parent, { editOnly: parent.ts })`, and `reconcile` uses `current ?? { ts: editOnly }`, so a stored record shadows `editOnly`.

## Wanted

For a `{ ts, msg }` parent, a stored `parent` whose ts differs from `parent.ts` is ignored (treated as no record: edit `parent.ts` once, then record it), like a thread recorded in another channel. Same for a `{ ts }` parent's stored replies, if they're keyed to the old thread.

## emoji-bot's workaround

Its leaderboard key includes the ts (`leaderboard:<ts>`), so a re-pointed leaderboard gets a fresh record. That's a fine pattern either way; no change needed there once this is fixed.

## Fix (done 2026-12-11)

For a ref parent (`{ ts }` or `{ ts, msg }`), `pass` compares the given ts with the recorded one: `state.parent.ts`, or for a `{ ts }` parent the new `SlotState.thread` (the ts its replies were recorded under, saved on its first run). When they differ, the state starts over, as for a thread recorded in another channel: the old message and replies are left be, the given ts is edited once and recorded, and replies post into the new thread. A `{ ts }` state saved before `thread` existed can't tell, so it carries on as before and records `thread` on its next run.

Tests (`tests/slots-more.test.ts`):
- `upsert({ ts })` re-pointed: the case above. The given ts is edited, then recorded, and the next run skips; the old pin keeps its text.
- A `{ ts }` parent re-pointed: replies recorded in the old thread stay there, and the next run posts them in the new thread.
