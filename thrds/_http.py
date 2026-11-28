"""One HTTP transport for the platform clients, on `urllib.request` (no `curl`, no third-party deps).

- `request`: one exchange. Any HTTP status comes back as a `Response`; only a
  failed connection or timeout raises (`TransportError`).
- `send`: `request` in a retry loop. A transport failure and a 5xx are retried
  (``idempotent`` requests only: after either, a write may have landed), with
  exponential backoff and jitter; every other response goes to the caller's
  ``parse``, which returns the result, raises its own error, or raises
  `Retryable` (a 429, an HTML interstitial on a 200, an empty body) to try
  again. When attempts run out, `Exhausted` carries the last failure.
- `multipart`: a ``multipart/form-data`` body (Discord's attachments).
- `fetch_bytes`: GET a URL's bytes (an image to attach, an emoji to save).

Every request sends a ``User-Agent``: Cloudflare refuses urllib's default
(``error code: 1010``), which is why Discord's client once shelled out to curl
(`specs/done/discord-app-emoji.md`).
"""
from __future__ import annotations

import json
import mimetypes
import random
import time
import urllib.request
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from email.message import Message
from pathlib import Path
from typing import TypeVar
from urllib.error import HTTPError, URLError

T = TypeVar("T")

USER_AGENT = "thrds (https://github.com/Open-Athena/thrds)"
TIMEOUT = 60.0
ATTEMPTS = 4
BACKOFF_BASE = 1.0
BACKOFF_CAP = 15.0
SNIPPET = 500


@dataclass(frozen=True)
class Response:
    status: int
    body: bytes
    headers: Mapping[str, str] = field(default_factory=dict)

    @property
    def text(self) -> str:
        return self.body.decode("utf-8", errors="replace")

    def snippet(self) -> str:
        """The body's first `SNIPPET` chars, for an error message."""
        return self.text.strip()[:SNIPPET]

    def json(self):
        """The body as JSON (``None`` when empty); raises ``json.JSONDecodeError``."""
        return json.loads(self.body) if self.body.strip() else None

    def retry_after(self) -> float | None:
        """The ``Retry-After`` header in seconds, when it's a number."""
        value = self.headers.get("Retry-After")
        try:
            return None if value is None else float(value)
        except ValueError:
            return None


class TransportError(Exception):
    """No HTTP response: the connection failed or timed out (``timed_out``)."""
    def __init__(self, reason: str, timed_out: bool):
        super().__init__(reason)
        self.timed_out = timed_out


class Retryable(Exception):
    """Raised by a `send` ``parse`` to try the request again (after ``delay`` s, or the backoff)."""
    def __init__(self, reason: str, delay: float | None = None):
        super().__init__(reason)
        self.reason = reason
        self.delay = delay


class Exhausted(Exception):
    """`send` gave up: ``reason`` is the last failure's, and ``response`` / ``transport`` hold it."""
    def __init__(self, reason: str, attempts: int, response: Response | None = None, transport: TransportError | None = None):
        super().__init__(f"{reason} (after {attempts} attempt{'' if attempts == 1 else 's'})")
        self.reason = reason
        self.attempts = attempts
        self.response = response
        self.transport = transport


def _headers(msg: Message | Mapping[str, str] | None) -> dict[str, str]:
    return {} if msg is None else {k: v for k, v in msg.items()}


def request(
    method: str,
    url: str,
    *,
    body: bytes | None = None,
    headers: Mapping[str, str] | None = None,
    timeout: float = TIMEOUT,
) -> Response:
    """One HTTP exchange. Any status returns a `Response`; a failed connection or timeout raises `TransportError`."""
    req = urllib.request.Request(url, data=body, headers={"User-Agent": USER_AGENT, **(headers or {})}, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return Response(resp.status, resp.read(), _headers(resp.headers))
    except HTTPError as e:
        return Response(e.code, e.read() or b"", _headers(e.headers))
    except TimeoutError as e:
        raise TransportError(f"timed out: {e}", timed_out=True) from e
    except URLError as e:
        raise TransportError(str(e.reason), timed_out=isinstance(e.reason, TimeoutError)) from e
    except ConnectionError as e:
        raise TransportError(str(e), timed_out=False) from e


def backoff(attempt: int) -> float:
    """Seconds before retry ``attempt + 1``: exponential from `BACKOFF_BASE`, plus up to 1 s jitter, at most `BACKOFF_CAP`."""
    return min(BACKOFF_BASE * (2 ** attempt) + random.uniform(0, 1.0), BACKOFF_CAP)


def send(
    method: str,
    url: str,
    parse: Callable[[Response], T],
    *,
    body: bytes | None = None,
    headers: Mapping[str, str] | None = None,
    idempotent: bool = True,
    attempts: int = ATTEMPTS,
    timeout: float = TIMEOUT,
    sleep: Callable[[float], None] = time.sleep,
    wait: Callable[[int], float] = backoff,
) -> T:
    """`request`, retried: see the module doc. ``parse`` sees every response that isn't a retried 5xx.
    ``wait(attempt)``: seconds before the next attempt when the failure names none (default `backoff`)."""
    for attempt in range(attempts):
        last_attempt = attempt + 1 >= attempts
        try:
            resp = request(method, url, body=body, headers=headers, timeout=timeout)
        except TransportError as e:
            if last_attempt or not idempotent:
                raise Exhausted(str(e), attempt + 1, transport=e) from e
            sleep(wait(attempt))
            continue
        if resp.status >= 500:
            reason = f"HTTP {resp.status}: {resp.snippet()}"
            if last_attempt or not idempotent:
                raise Exhausted(reason, attempt + 1, response=resp)
            sleep(wait(attempt))
            continue
        try:
            return parse(resp)
        except Retryable as r:
            if last_attempt:
                raise Exhausted(r.reason, attempt + 1, response=resp) from r
            sleep(r.delay if r.delay is not None else wait(attempt))
    raise AssertionError("unreachable: the last attempt returns or raises")


def multipart(fields: Sequence[tuple[str, str]], files: Sequence[tuple[str, Path]]) -> tuple[bytes, str]:
    """A ``multipart/form-data`` body and its ``Content-Type``: text ``fields``, then ``files`` (``(name, path)``,
    typed by extension, as curl's ``-F name=@path`` did)."""
    boundary = f"thrds-{uuid.uuid4().hex}"
    out = bytearray()
    for name, value in fields:
        out += f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n'.encode()
        out += value.encode() + b"\r\n"
    for name, path in files:
        filename = path.name.replace('"', "%22")
        out += f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{filename}"\r\n'.encode()
        ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        out += f"Content-Type: {ctype}\r\n\r\n".encode() + path.read_bytes() + b"\r\n"
    out += f"--{boundary}--\r\n".encode()
    return bytes(out), f"multipart/form-data; boundary={boundary}"


def fetch_bytes(url: str, *, label: str | None = None, sleep: Callable[[float], None] = time.sleep) -> bytes:
    """GET ``url``'s body (retrying a 429, a 5xx and transport failures); a 4xx raises ``RuntimeError``."""
    def parse(resp: Response) -> bytes:
        if resp.status == 429:
            raise Retryable(f"HTTP 429: {resp.snippet()}", resp.retry_after())
        if not 200 <= resp.status < 300:
            raise RuntimeError(f"{label or 'GET ' + url}: HTTP {resp.status}: {resp.snippet()}")
        return resp.body

    try:
        return send("GET", url, parse, sleep=sleep)
    except Exhausted as e:
        raise RuntimeError(f"{label or 'GET ' + url}: {e}") from e
