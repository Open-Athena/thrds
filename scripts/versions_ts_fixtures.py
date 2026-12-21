#!/usr/bin/env python
"""Write ``versions-diff.json`` into a `ts` checkout's ``tests/fixtures/``: real `thrds.versions` output for the
viewer's tests. Built from `tests.test_versions.build_demo`; commit shas are replaced by stable placeholders so the
fixture only changes when the format does.

    python scripts/versions_ts_fixtures.py <ts-checkout>/tests/fixtures
"""
from __future__ import annotations

import json
import sys
import tempfile
from contextlib import closing
from pathlib import Path

root = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root))

from tests.test_versions import Repo, _threads, build_demo  # noqa: E402
from thrds.versions import Session, block_diff, parse_blocks  # noqa: E402
from thrds.versions_view import messages_json  # noqa: E402

TABLE_A = '| name | n |\n|---|---|\n| x | 1 |\n| y | 2 |'
TABLE_B = '| name | n |\n|---|---|\n| x | 1 |\n| y | 3 |\n| z | 4 |'
# A thread with the shapes the `slack` and `blocks` views draw: a standard and a custom emoji, a nested list, a table,
# and another person's reply.
RICH = (
    'Plan :tada: for the week\n\n+++\n\nSteps:\n- one ![:custom:](emoji-custom.png)\n    - nested\n- two\n\n'
    f'{TABLE_A}\n\n+++ @alice\n\nLooks good.\n\n+++\n\nThanks!\n\n<!-- reactions: +1 custom -->\n'
)


def main(out_dir: str) -> None:
    (root / 'tmp').mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root / 'tmp') as d:
        repo = build_demo(Path(d))
        session = Session(repo.d)
        try:
            data = {
                'diff': session.diff(repo.shas[1], repo.shas[2]),
                'table': block_diff(parse_blocks(TABLE_A)[0], parse_blocks(TABLE_B)[0]),
                'timeline': session.timeline(),
                'messages': {'a': messages_json(session, repo.shas[1]), 'b': messages_json(session, repo.shas[2])},
            }
        finally:
            session.close()
        (Path(d) / 'rich').mkdir()
        rich = Repo(Path(d) / 'rich')
        sha = rich.commit('thrds: init rich', {'thrds.yml': _threads({'plan': {'state': 'draft'}}), '01-plan.md': RICH})
        with closing(Session(rich.d)) as session:
            data['rich'] = messages_json(session, sha)
        text = json.dumps(data, indent=2, ensure_ascii=False) + '\n'
        for k, sha in enumerate(rich.shas):
            text = text.replace(sha, 'f' * 40)
        data = json.loads(text)
        text = json.dumps(data, indent=2, ensure_ascii=False) + '\n'
        for k, sha in enumerate(repo.shas):
            text = text.replace(sha, f'{k:x}' * 40)
    times = json.loads(text)
    for k, r in enumerate(times['timeline']):
        r['time'] = 1797000000 + 60 * (len(times['timeline']) - k)
    path = Path(out_dir) / 'versions-diff.json'
    path.write_text(json.dumps(times, indent=2, ensure_ascii=False) + '\n')
    print(f'wrote {path}', file=sys.stderr)


if __name__ == '__main__':
    main(sys.argv[1])
