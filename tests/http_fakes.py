"""Fakes for `thrds._http`'s one network call, `urllib.request.urlopen` (patch ``thrds._http.urllib.request.urlopen``)."""
from __future__ import annotations

import io
from collections.abc import Mapping
from urllib.error import HTTPError


class Resp:
    """A `urlopen` response: ``status``, ``headers``, and ``read()`` → ``body``."""

    def __init__(self, body: bytes = b"", status: int = 200, headers: Mapping[str, str] | None = None):
        self.body = body
        self.status = status
        self.headers = dict(headers or {})

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self) -> bytes:
        return self.body


def answer(req, reply):
    """What `urlopen` does for ``reply``: a `Resp` (status ≥ 400 raises `HTTPError`, as urllib does), ``(status,
    body)``, or an exception to raise."""
    if isinstance(reply, BaseException):
        raise reply
    if isinstance(reply, tuple):
        status, body = reply
        reply = Resp(body.encode() if isinstance(body, str) else body, status)
    if reply.status >= 400:
        raise HTTPError(req.full_url, reply.status, "error", reply.headers, io.BytesIO(reply.body))
    return reply
