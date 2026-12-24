"""`thrds.versions`: a session's revisions and raw history, and running the diff engine (`specs/version-viewer.md`).

The diff's own cases are the TS engine's (`tests/versions/spec.test.ts` on `ts`). `Repo` and `build_demo` are shared
with `tests/test_versions_view.py`.
"""
from __future__ import annotations

import json
import os
import subprocess
from contextlib import closing
from pathlib import Path

import pytest
import yaml

from thrds.versions import WORKTREE, Session, VersionsError, engine, raw_etag, raw_json, raw_revisions, resolve, revisions, worktree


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


# --- the working tree ---


T = 1_700_000_000


def build_dirty(d: Path) -> tuple[Repo, str]:
    """A session with one commit, then in the working tree: ``01-alpha.md`` edited, ``02-beta.md`` deleted, an
    untracked session file (``03-gamma.md``), and untracked files that aren't session files or aren't at the root."""
    r = Repo(d)
    draft = {'state': 'draft'}
    head = r.commit('thrds: init', {
        'thrds.yml': _threads({'alpha': draft, 'beta': draft}),
        '01-alpha.md': ALPHA,
        '02-beta.md': 'Beta OP.\n',
        'notes.md': 'Tracked notes.\n',
    })
    (d / '01-alpha.md').write_text(ALPHA_V2)
    (d / '02-beta.md').unlink()
    (d / '03-gamma.md').write_text('Gamma OP.\n')
    (d / 'scratch.txt').write_text('not a session file\n')
    (d / 'sub').mkdir()
    (d / 'sub' / '04-delta.md').write_text('not at the root\n')
    os.utime(d / '01-alpha.md', (T, T))
    os.utime(d / '03-gamma.md', (T + 5, T + 5))
    # A deletion leaves no file to stat: the directory's mtime stands in for it.
    os.utime(d, (T + 9, T + 9))
    return r, head


def test_raw_adds_the_working_tree_when_it_differs_from_head(tmp_path):
    r, head = build_dirty(tmp_path)
    with closing(Session(r.d)) as s:
        wt = worktree(s, head)
        raw = raw_json(s, 'demo', wt=wt)
        head_tree = s.git.tree(head)
    oid = {name: _git(r.d, 'hash-object', name).strip() for name in ('01-alpha.md', '03-gamma.md')}
    assert wt is not None
    assert raw['revisions'][0] == {
        'sha': WORKTREE, 'parent': head, 'time': T + 9, 'author': 'Test', 'message': 'uncommitted changes', 'refs': [],
        'stamp': wt.stamp,
    }
    assert [(rev['sha'], rev['parent'], rev['message'], rev['refs']) for rev in raw['revisions'][1:]] == [
        (head, None, 'thrds: init', ['HEAD']),
    ]
    assert raw['trees'] == {
        WORKTREE: {
            '01-alpha.md': oid['01-alpha.md'],
            '03-gamma.md': oid['03-gamma.md'],
            'notes.md': head_tree['notes.md'],
            'thrds.yml': head_tree['thrds.yml'],
        },
        head: head_tree,
    }
    assert {name: raw['blobs'][raw['trees'][WORKTREE][name]] for name in ('01-alpha.md', '03-gamma.md')} == {
        '01-alpha.md': ALPHA_V2, '03-gamma.md': 'Gamma OP.\n',
    }
    assert sorted(raw['blobs']) == sorted({o for t in raw['trees'].values() for o in t.values()})


def test_raw_sends_the_tracking_refs_and_the_snapshots_outside_the_history(tmp_path):
    """A staging snapshot is a commit of its own (`commit-tree`, thread files only), not in ``HEAD``'s history: its
    tree goes with the history so the page can compare it with the newest version. Its ref moving changes the ETag,
    though no commit did."""
    r = Repo(tmp_path)
    r.commit('thrds: init', {'thrds.yml': _threads({'alpha': {'state': 'draft'}}), '01-alpha.md': ALPHA})
    r.commit('edit alpha', {'01-alpha.md': ALPHA_V2})
    blob = _git(r.d, 'hash-object', '-w', '01-alpha.md').strip()
    tree = subprocess.run(
        ['git', 'mktree'], cwd=r.d, input=f'100644 blob {blob}\t01-alpha.md\n', check=True, capture_output=True, text=True,
    ).stdout.strip()
    snap = _git(r.d, 'commit-tree', tree, '-p', r.shas[0], '-m', 'staging').strip()
    _git(r.d, 'update-ref', 'refs/remotes/staging', snap)
    _git(r.d, 'update-ref', 'refs/remotes/prod', r.shas[0])
    _git(r.d, 'update-ref', 'refs/remotes/g/main', r.shas[0])
    time = lambda sha: int(_git(r.d, 'show', '-s', '--format=%ct', sha))
    with closing(Session(r.d)) as s:
        raw = raw_json(s, 'demo')
        revs = raw_revisions(s)
        before = raw_etag('demo', s, revs)
        _git(r.d, 'update-ref', 'refs/remotes/staging', r.shas[1])
        after = raw_etag('demo', s, revs)
    assert (raw['remotes'], sorted(raw['trees']), raw['trees'][snap], before != after) == (
        {
            'g/main': {'sha': r.shas[0], 'time': time(r.shas[0])},
            'prod': {'sha': r.shas[0], 'time': time(r.shas[0])},
            'staging': {'sha': snap, 'time': time(snap)},
        },
        sorted([*r.shas, snap]),
        {'01-alpha.md': _git(r.d, 'rev-parse', 'HEAD:01-alpha.md').strip()},
        True,
    )


def test_the_working_tree_stamp_follows_its_files(tmp_path):
    """Same files, same stamp (it's what the page keys its caches on); an edit changes it."""
    r, head = build_dirty(tmp_path)
    with closing(Session(r.d)) as s:
        before, again = worktree(s, head), worktree(s, head)
        (r.d / '03-gamma.md').write_text('Gamma OP, edited.\n')
        after = worktree(s, head)
    assert (before.stamp == again.stamp, before.stamp == after.stamp) == (True, False)


def _stage_then_revert(d: Path) -> None:
    (d / '01-alpha.md').write_text(ALPHA_V2)
    _git(d, 'add', '01-alpha.md')
    (d / '01-alpha.md').write_text(ALPHA)


@pytest.mark.parametrize('change', [
    pytest.param(lambda d: None, id='clean'),
    pytest.param(lambda d: (d / 'scratch.txt').write_text('x\n'), id='untracked-non-session-file'),
    pytest.param(lambda d: ((d / 'sub').mkdir(), (d / 'sub' / '02-beta.md').write_text('x\n')), id='not-at-the-root'),
    pytest.param(lambda d: os.utime(d / '01-alpha.md', (T, T)), id='touched'),
    pytest.param(_stage_then_revert, id='staged-then-reverted'),
])
def test_no_working_tree_revision_when_its_files_match_head(tmp_path, change):
    """The pseudo-revision is the working tree, not the index: a change staged and then undone on disk is none."""
    r = Repo(tmp_path)
    head = r.commit('thrds: init', {'thrds.yml': _threads({'alpha': {'state': 'draft'}}), '01-alpha.md': ALPHA})
    change(tmp_path)
    with closing(Session(r.d)) as s:
        assert worktree(s, head) is None
