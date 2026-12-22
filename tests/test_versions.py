"""`thrds.versions`: a session's revisions and raw history, and running the diff engine (`specs/version-viewer.md`).

The diff's own cases are the TS engine's (`tests/versions/spec.test.ts` on `ts`). `Repo` and `build_demo` are shared
with `tests/test_versions_view.py`.
"""
from __future__ import annotations

import json
import subprocess
from contextlib import closing
from pathlib import Path

import pytest
import yaml

from thrds.versions import Session, VersionsError, engine, raw_json, resolve, revisions


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(['git', *args], cwd=repo, check=True, capture_output=True, text=True).stdout


class Repo:
    """A session repo built commit by commit; ``shas`` in commit order."""

    def __init__(self, d: Path):
        self.d = d
        self.shas: list[str] = []
        _git(d, 'init', '-q', '-b', 'main')
        _git(d, 'config', 'user.email', 'test@example.com')
        _git(d, 'config', 'user.name', 'Test')

    def commit(self, msg: str, files: dict[str, str | dict | None]) -> str:
        for name, content in files.items():
            path = self.d / name
            if content is None:
                _git(self.d, 'rm', '-q', name)
                continue
            path.write_text(yaml.safe_dump(content, sort_keys=False) if isinstance(content, dict) else content)
            _git(self.d, 'add', name)
        _git(self.d, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', msg)
        sha = _git(self.d, 'rev-parse', 'HEAD').strip()
        self.shas.append(sha)
        return sha


LEGACY_DOC = """Intro line.

=== alpha

Alpha OP with a [link](https://a.example/one).

+++

Alpha reply one.

=== beta

Beta OP.
"""

ALPHA = 'Alpha OP with a [link](https://a.example/one).\n\n+++\n\nAlpha reply one.\n'
ALPHA_V2 = 'Alpha OP with a [link](https://a.example/two).\n\n+++\n\nAlpha reply one, revised.\n'


def _threads(states: dict[str, dict]) -> dict:
    return {'session_id': 'sid', 'platform': 'slack', 'threads': states}


def build_demo(d: Path) -> Repo:
    """A session in ``d``: init (legacy doc) → migrate → edits → reorder → promote → rename, with staging and
    upstream refs."""
    r = Repo(d)
    r.commit('thrds: init demo', {
        'thrds.yml': {'session_id': 'sid', 'doc_path': 'demo.md', 'platform': 'slack'},
        'demo.md': LEGACY_DOC,
    })
    draft = {'state': 'draft'}
    r.commit('thrds: migrate demo.md → per-thread files', {
        'demo.md': None,
        '00-preamble.md': 'Intro line.\n',
        '01-alpha.md': ALPHA,
        '02-beta.md': 'Beta OP.\n',
        'thrds.yml': _threads({'preamble': draft, 'alpha': draft, 'beta': draft}),
    })
    r.commit('v2: edit alpha, reply in beta', {
        '01-alpha.md': ALPHA_V2,
        '02-beta.md': 'Beta OP.\n\n+++\n\nBeta reply.\n',
    })
    _git(r.d, 'mv', '01-alpha.md', '02-alpha.md.tmp')
    _git(r.d, 'mv', '02-beta.md', '01-beta.md')
    _git(r.d, 'mv', '02-alpha.md.tmp', '02-alpha.md')
    r.commit('thrds: reorder', {})
    posted = {
        'state': 'posted',
        'remotes': {'prod': {'channel': 'C1', 'msg_ts': ['1.1', '1.2']}},
    }
    r.commit('thrds: promote alpha', {
        'thrds.yml': {**_threads({'preamble': draft, 'alpha': posted, 'beta': draft}), 'channel_names': {'C1': 'general'}},
    })
    _git(r.d, 'mv', '02-alpha.md', '02-alpha2.md')
    r.commit('rename alpha', {
        'thrds.yml': {**_threads({'preamble': draft, 'alpha2': posted, 'beta': draft}), 'channel_names': {'C1': 'general'}},
    })
    _git(r.d, 'update-ref', 'refs/remotes/staging', r.shas[2])
    _git(r.d, 'update-ref', 'refs/heads/upstream', r.shas[2])
    return r


@pytest.fixture(scope='module')
def repo(tmp_path_factory) -> Repo:
    """`build_demo`, shared by the module's tests, which only read it."""
    return build_demo(tmp_path_factory.mktemp('session'))


# --- revisions ---


def test_revisions_newest_first_with_their_refs(repo):
    assert [(r.sha, r.parent, r.message, r.refs) for r in revisions(repo.d)] == [
        (repo.shas[5], repo.shas[4], 'rename alpha', ('HEAD',)),
        (repo.shas[4], repo.shas[3], 'thrds: promote alpha', ()),
        (repo.shas[3], repo.shas[2], 'thrds: reorder', ()),
        (repo.shas[2], repo.shas[1], 'v2: edit alpha, reply in beta', ('upstream', 'staging')),
        (repo.shas[1], repo.shas[0], 'thrds: migrate demo.md → per-thread files', ()),
        (repo.shas[0], None, 'thrds: init demo', ()),
    ]


def test_resolve_takes_only_shas_and_head_names(repo):
    """A value from a URL can't reach git as an option."""
    with pytest.raises(VersionsError) as e:
        resolve(repo.d, '--output=x')
    assert ((resolve(repo.d, repo.shas[2][:7]), resolve(repo.d, 'HEAD~1')), str(e.value)) == (
        (repo.shas[2], repo.shas[4]), "not a revision: '--output=x'",
    )


# --- the engine ---


def test_engine_reads_the_raw_history(repo):
    """The timeline as the engine computes it: kinds from the `thrds: <verb>` prefix, a summary per revision."""
    with closing(Session(repo.d)) as s:
        timeline = json.loads(engine(raw_json(s, 'demo'), 'timeline'))
    assert [(r['sha'], r['kind'], r['refs'], r['summary']) for r in timeline] == [
        (repo.shas[5], 'edit', ['HEAD'], 'alpha → alpha2'),
        (repo.shas[4], 'promote', [], 'alpha: state draft → posted, target – → #general'),
        (repo.shas[3], 'reorder', [], 'beta: moved 02 → 01 · alpha: moved 01 → 02'),
        (repo.shas[2], 'edit', ['upstream', 'staging'], 'alpha: 2 messages edited · beta: +1 message'),
        (repo.shas[1], 'migrate', [], 'split into per-thread files'),
        (repo.shas[0], 'init', [], '3 threads: preamble, alpha, beta'),
    ]


def test_engine_errors_and_a_missing_node(repo, monkeypatch):
    with closing(Session(repo.d)) as s:
        raw = raw_json(s, 'demo')
    with pytest.raises(VersionsError) as bad:
        engine(raw, 'diff', '--bogus', repo.shas[0])
    monkeypatch.setattr('thrds.versions.shutil.which', lambda _: None)
    with pytest.raises(VersionsError) as missing:
        engine(raw, 'timeline')
    assert (str(bad.value).split('\n'), str(missing.value)) == (
        ['unknown option: --bogus', 'usage: engine.mjs timeline | diff [--ws] [--text [--full]] [A] B | messages SHA'],
        '`slck versions log` / `diff` run the diff engine with node, which is not on PATH',
    )
