# `slck versions`: pair a lengthened message as an edit

## Problem

`align` pairs two non-equal messages as *edited* only when `_ratio` is ≥ `SIMILARITY` (0.5). `_ratio` is `SequenceMatcher.ratio()` over words: 2·matched / (len A + len B). So a message that keeps nearly all of its text but grows a lot scores low, because the new words count against it in the denominator. It then shows as **removed** plus **added**, two full blocks, instead of one message with insertions marked.

Real case, from a 4-thread private session checked in the viewer on 2026-12-20:

| Change | Words A → B | Matched | `ratio()` | `_ratio` | matched / shorter |
| --- | --- | --- | --- | --- | --- |
| Reply kept its first sentence, reworded the second and added three more | 22 → 69 | 19 | 0.42 | 0.21 | 0.86 |
| Reply rewritten from scratch on the same topic | 41 → 78 | 12 | 0.20 | 0.13 | 0.29 |

The first row is obviously an edit: 19 of its 22 words survive. The second is reasonable as removed + added.

`_ratio` also returns `quick_ratio() * 0.5` when the quick bound is below the threshold. That halves the score it reports. The pairing decision comes out the same, but the number isn't a ratio of anything, which will mislead anyone who tunes the threshold later.

## Proposal

1. Pair when either measure clears its bar:
   - `ratio() ≥ SIMILARITY`, as today;
   - or containment, `matched / min(len A, len B)`, is ≥ `CONTAINMENT` (≈ 0.7), with the shorter side at least `MIN_CONTAINED_WORDS` long (≈ 5). The floor stops two short messages that share a few words from pairing.

   Use the larger of the two scores when choosing the best candidate inside a `replace` run.
2. `_ratio` reports the real score. Keep the quick bounds as early exits, but return a value that can't clear either bar (e.g. `0.0`), not a scaled bound.
3. Apply the same pairing to blocks (`_block_sim`) and table rows and columns, which share `_ratio`, so a paragraph that grew pairs the same way a message does.

## Tests

- Unit: the two rows above as fixture strings, with neutral text of the same shape (22 → 69 words keeping 19; 41 → 78 keeping 12). Assert that `thread_diff` gives `edit` for the first and `del` + `ins` for the second, as exact lists of `(op, a, b)`.
- The floor: two 3-word messages sharing 2 words stay `del` + `ins`.
- The existing fixtures keep their current diffs. Regenerate `tests/fixtures/versions-diff.json` on `ts`, and check it's unchanged or changes only where intended.

## Status: done

Implemented in `thrds/versions.py` as proposed, with these changes:

- **`_similarity` replaces `_ratio`.** It returns `difflib`'s ratio over words when the two texts pair, and `None` when they don't. `_pairs(matched, la, lb)` holds the rule: ratio ≥ `SIMILARITY` (0.5), or containment ≥ `CONTAINMENT` (0.7) with the shorter side at least `MIN_CONTAINED_WORDS` (5). Its early exit applies the same rule to the words both sides share regardless of order (what `quick_ratio` counts), an upper bound on the matched count, so no scaled score is reported.
- **`align` takes `None` for "don't pair"** instead of a `threshold`; among the A items that do pair with a B item, it picks the highest score. Messages, blocks (`_block_sim`, `None` across block kinds), table columns and table rows all use `_similarity`.
- **Candidates rank by ratio, not by the larger of the two scores.** Containment is never below ratio, so "the larger" always means containment, and it would rank a short message wholly contained in a long one above a near-identical long one. Ratio still prefers the candidate sharing more words relative to both sizes.
- **The floor test was wrong as written:** two 3-word messages sharing 2 words have ratio 0.67, so they already pair by ratio. `test_similarity` instead covers the floor with a 4-word message wholly contained in 40 words (stays apart) next to a 5-word one (pairs), plus 7 of 10 words surviving (pairs, containment 0.7) and 6 of 10 (stays apart).
- **Tests:** `test_lengthened_message_is_an_edit_and_a_same_topic_rewrite_is_remove_plus_add` (garden-committee text: 24 → 82 words keeping 20, ratio 0.38, containment 0.83; and 39 → 75 keeping 4) and the parametrized `test_similarity`. The first failed before the fix (`del` + `ins`).
- **The TS fixture** (`tests/fixtures/versions-diff.json` on `ts`) regenerates byte-identical, so the `ts` branch and the vendored bundle don't change.
- **On the private session that prompted this:** the lengthened reply is now one edited message, and the reply rewritten from scratch is still removed plus added.
