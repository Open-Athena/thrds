#!/usr/bin/env python
"""TS parity fixtures for reading a Slack message back as Markdown: every input the reader's own tests pass
`mrkdwn.to_markdown`, `richtext.render_elements` and `tableblock.cell_markdown`, with what each gave.

    scripts/read_ts_fixtures.py <ts-checkout>/tests/fixtures

Runs those tests with the three functions wrapped to record their calls, and writes `slack-read.json`, which
`tests/versions/read.test.ts` (ts) checks `toMarkdown`, `renderElements` and `cellMarkdown` against.
"""
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from thrds import mrkdwn, richblocks, richtext, slack, tableblock  # noqa: E402

TESTS = [
    'test_fence_normalization.py',
    'test_image_blocks.py',
    'test_mrkdwn.py',
    'test_richblocks.py',
    'test_richtext.py',
    'test_slack_rich_lists.py',
    'test_slack_rich_readback.py',
    'test_slack_tables.py',
    'test_tableblock.py',
]

calls: dict[str, dict[str, dict]] = {'to_markdown': {}, 'render_elements': {}, 'cell_markdown': {}}


def recording(name, fn, args_of):
    def wrapper(*args, **kwargs):
        out = fn(*args, **kwargs)
        case = args_of(*args, **kwargs)
        calls[name].setdefault(json.dumps(case, sort_keys=True, ensure_ascii=False), {**case, 'out': out})
        return out
    return wrapper


to_markdown = recording('to_markdown', mrkdwn.to_markdown, lambda text: {'in': text})
render_elements = recording('render_elements', richtext.render_elements, lambda elements: {'in': elements})
cell_markdown = recording('cell_markdown', tableblock.cell_markdown, lambda cell, *, header=False: {'in': cell, 'header': header})
mrkdwn.to_markdown = slack._slack_to_md = to_markdown
richtext.render_elements = tableblock.render_elements = richblocks.render_elements = render_elements
tableblock.cell_markdown = cell_markdown

code = pytest.main(['-q', '-p', 'no:cacheprovider', *(str(ROOT / 'tests' / t) for t in TESTS)])
if code != 0:
    sys.exit(f'the reader tests failed ({code}); no fixtures written')
out = Path(sys.argv[1]) / 'slack-read.json'
fixtures = {name: [cases[k] for k in sorted(cases)] for name, cases in calls.items()}
out.write_text(json.dumps(fixtures, indent=1, ensure_ascii=False) + '\n')
print(f'wrote {out}: ' + ', '.join(f'{len(v)} {k}' for k, v in fixtures.items()), file=sys.stderr)
