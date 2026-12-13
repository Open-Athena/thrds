"""Slack read-back of headings, dividers, task lists, code languages and multi-block messages.

The shapes are what Slack stored for probes in a DM (2026-12-12; IDs scrubbed), in ``tests/fixtures/slack-rich/``:

- r01: a ``markdown`` block holding headings, lists, a task list, ``---``, a fence with a language and a quote. Slack
  stores it translated: a ``header`` block (with ``level``) per heading, ``rich_text`` blocks around a ``divider``.
- r02: ``header`` blocks (levels 1–4 and none) between ``section`` blocks, then a ``divider``.
- r04: the same translation, from ``chat.postMessage``'s ``markdown_text`` argument.

People make the same shapes: a heading pasted into Slack's composer (e.g. rich text copied from Granola) is stored
as a ``header`` block.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from thrds.slack import SlackClient

FIXTURES = Path(__file__).parent / 'fixtures' / 'slack-rich'


def stored(name: str) -> dict:
    return json.loads((FIXTURES / f'{name}.json').read_text())['steps'][-1]['stored']


R01 = '''# R01 H1 heading

## H2 heading

### H3 heading

#### H4 heading

A paragraph with ~~strike~~, **bold**, *italic* and `code`.

- bullet
    - nested bullet
        - deeper bullet
- back out
1. one
2. two
    1. nested ordered
1. three
- [ ] open task
- [x] done task

---

```python
print("hi")
```
> a quote

After everything.'''

R02 = '''# R02 header, no level

# Level 1

Under level 1.

## Level 2

Under level 2.

### Level 3

Under level 3.

#### Level 4

Under level 4.

---

After a divider.'''

R04 = '''## R04 markdown_text argument

- a
    - b

---

- [x] done'''


@pytest.mark.parametrize('name, md', [
    ('r01-markdown-rich', R01),
    ('r02-header-levels', R02),
    ('r04-markdown-text', R04),
])
def test_read_back(name, md):
    """Every block reads back, in order: ``header`` as ``#``×level (no level: ``#``), ``divider`` as ``---``, each
    ``rich_text`` block in place. A fence keeps its language; a checklist reads back as ``- [ ]`` / ``- [x]``,
    without the strikethrough Slack adds to a checked item's text."""
    assert SlackClient._message_markdown(stored(name)) == md
