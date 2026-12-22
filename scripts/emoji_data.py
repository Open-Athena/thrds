#!/usr/bin/env python
"""Write ``src/versions/emoji-data.json``: Python's `emoji` library's alias tables, so the TS engine names emoji
exactly as `thrds.versions` does.

- ``emojize``: name → character, for every name `emoji.emojize(':name:', language='alias')` knows whose spelling a
  ``:name:`` pattern in thrds can match (``[a-z0-9_+'-]+``).
- ``demojize``: character → name, as `emoji.demojize(c, language='alias')` gives it, kept only where that name is one
  a reactions line accepts (`thrds.reactions._NAME`).

Run with the `py` checkout's venv: ``~/c/thrds/.venv/bin/python scripts/emoji_data.py``.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import emoji
from emoji import EMOJI_DATA

NAME = re.compile(r"^[a-z0-9_+'\-]+$")
REACTION = re.compile(r"^[a-z0-9_+'-]+(?:::skin-tone-[2-6])?$")


def main() -> None:
    names = set()
    for d in EMOJI_DATA.values():
        for n in [d.get('en'), *d.get('alias', [])]:
            if n and n.startswith(':') and n.endswith(':') and NAME.match(n[1:-1]):
                names.add(n[1:-1])
    emojize = {}
    for n in sorted(names):
        u = emoji.emojize(f':{n}:', language='alias')
        if u != f':{n}:':
            emojize[n] = u
    demojize = {}
    for e in sorted(EMOJI_DATA):
        alias = emoji.demojize(e, language='alias')
        if alias.startswith(':') and alias.endswith(':') and alias.count(':') == 2 and REACTION.match(alias[1:-1]):
            demojize[e] = alias[1:-1]
    out = Path(__file__).resolve().parent.parent / 'src' / 'versions' / 'emoji-data.json'
    data = {'version': emoji.__version__, 'emojize': emojize, 'demojize': demojize}
    out.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n')
    print(f'wrote {out}: {len(emojize)} names, {len(demojize)} characters', file=sys.stderr)


if __name__ == '__main__':
    main()
