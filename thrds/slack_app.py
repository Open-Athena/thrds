"""Slack app manifests as code: the configuration-token store, the apps' client-credential store, the
`apps.manifest.*` calls, the manifest file's header line, and the normalized live ↔ local diff. CLI:
`thrds/slack_app_cli.py` (`slck app …`); design: `specs/done/slack-app-manifests.md`. Installing through OAuth:
`thrds/slack_app_install.py`.

The manifest API takes an app configuration token, which belongs to a user and a workspace (not an app) and lasts 12
hours. Its refresh token gets a new pair from `tooling.tokens.rotate`. `TokenStore` keeps one pair per team, and
`fresh_token` rotates when the access token has under `ROTATE_MARGIN` seconds left, holding a lock across the rotate
and the write, so two runs can't both spend the same refresh token.
"""
from __future__ import annotations

import copy
import fcntl
import json
import os
import tempfile
import time
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from difflib import unified_diff
from pathlib import Path

import yaml

from .slack import SlackApiError, api_request

APPS_URL = "https://api.slack.com/apps"
DEFAULT_MANIFEST = "slack-manifest.yml"
HEADER_PREFIX = "# thrds-slack-app:"
# Rotate when the access token has less than this left (seconds).
ROTATE_MARGIN = 300

# Lists that are really sets: sorted on both sides before diffing.
SET_PATHS: tuple[tuple[str, ...], ...] = (
    ("oauth_config", "scopes", "bot"),
    ("oauth_config", "scopes", "user"),
    ("oauth_config", "redirect_urls"),
    ("settings", "event_subscriptions", "bot_events"),
    ("settings", "event_subscriptions", "user_events"),
)

# Keys `apps.manifest.export` fills in with their defaults, which a hand-written manifest leaves out (seen exporting a
# live app, 2026-12-13; the export had no `_metadata`, despite the docs' example). Normalizing drops one from either
# side only while it holds this default, so a file that sets it, or an app changed in the web UI, still diffs.
EXPORT_DEFAULTS: dict[tuple[str, ...], object] = {
    ("oauth_config", "pkce_enabled"): False,  # PKCE on the app's OAuth flow
    ("settings", "app_level_token_rotation_enabled"): False,  # rotation of app-level (`xapp-`) tokens
    ("settings", "is_mcp_enabled"): False,  # not in the manifest reference yet
}


def _now() -> float:
    return time.time()


def config_dir() -> Path:
    return Path.home() / ".config" / "thrds"


def default_store_path() -> Path:
    return config_dir() / "slack-app-tokens.json"


def default_creds_path() -> Path:
    return config_dir() / "slack-app-credentials.json"


class JsonStore:
    """A JSON object in a mode-600 file, in a mode-700 dir. Writes are atomic (a temp file in the same dir, then
    `os.replace`); `locked` holds an exclusive `flock` on a sibling ``.lock`` file."""

    def __init__(self, path: Path):
        self.path = path
        self.lock_path = self.path.with_name(self.path.name + ".lock")

    def _ensure_dir(self) -> None:
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(self.path.parent, 0o700)

    def read(self) -> dict:
        return json.loads(self.path.read_text()) if self.path.exists() else {}

    def write(self, raw: dict) -> None:
        self._ensure_dir()
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=f".{self.path.name}.", suffix=".tmp")
        try:
            with os.fdopen(fd, "w") as f:
                json.dump(raw, f, indent=2)
                f.write("\n")
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, self.path)
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise

    @contextmanager
    def locked(self) -> Iterator[None]:
        self._ensure_dir()
        fd = os.open(self.lock_path, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)


@dataclass(frozen=True)
class TokenEntry:
    """One team's configuration token pair. ``exp`` is the access token's expiry (epoch seconds)."""
    team_id: str
    user_id: str
    token: str
    refresh_token: str
    exp: int


class NoToken(LookupError):
    """No stored configuration token answers the team asked for (or several do, and none was named)."""


class TokenDead(RuntimeError):
    """Slack refused the stored refresh token: the user has to generate a new pair."""
    def __init__(self, team_id: str, code: str):
        super().__init__(
            f"the stored configuration token for {team_id} is dead ({code}): generate a new one under "
            f'"Your App Configuration Tokens" at {APPS_URL}, then run `slck app login`'
        )
        self.team_id = team_id
        self.code = code


class TokenStore(JsonStore):
    """``{team_id: {user_id, token, refresh_token, exp}}``: one configuration token pair per team."""

    def __init__(self, path: Path | None = None):
        super().__init__(path or default_store_path())

    def load(self) -> dict[str, TokenEntry]:
        return {team: TokenEntry(team_id=team, **fields) for team, fields in self.read().items()}

    def save(self, entries: Mapping[str, TokenEntry]) -> None:
        self.write({
            team: {"user_id": e.user_id, "token": e.token, "refresh_token": e.refresh_token, "exp": e.exp}
            for team, e in sorted(entries.items())
        })


@dataclass(frozen=True)
class AppCreds:
    """An app's OAuth client credentials, from `apps.manifest.create` or its Basic Information page. The client ID
    is public (every authorize URL carries it); the secret stays out of ``repr``."""
    client_id: str
    client_secret: str = field(repr=False)


class NoCreds(LookupError):
    """No client credentials are stored for the app."""


class CredStore(JsonStore):
    """``{app_id: {client_id, client_secret}}``: what `slck app install` needs to run an app's OAuth flow. `create`
    keeps them; `slck app creds` enters them for an app made another way. Nothing here prints them."""

    def __init__(self, path: Path | None = None):
        super().__init__(path or default_creds_path())

    def load(self) -> dict[str, AppCreds]:
        return {app: AppCreds(**fields) for app, fields in self.read().items()}

    def get(self, app_id: str) -> AppCreds:
        creds = self.load().get(app_id)
        if creds is None:
            raise NoCreds(f"no client credentials stored for app {app_id}: run `slck app creds`")
        return creds

    def put(self, app_id: str, creds: AppCreds) -> None:
        with self.locked():
            raw = self.read()
            raw[app_id] = {"client_id": creds.client_id, "client_secret": creds.client_secret}
            self.write(dict(sorted(raw.items())))


def rotate(refresh_token: str) -> TokenEntry:
    """Trade a refresh token for a new access + refresh token pair (`tooling.tokens.rotate`)."""
    r = api_request("tooling.tokens.rotate", None, {"refresh_token": refresh_token}, form=True)
    return TokenEntry(
        team_id=r["team_id"],
        user_id=r["user_id"],
        token=r["token"],
        refresh_token=r["refresh_token"],
        exp=int(r["exp"]),
    )


def login(store: TokenStore, refresh_token: str) -> TokenEntry:
    """Rotate ``refresh_token`` right away (which checks it, and names its team and user), and store the new pair."""
    with store.locked():
        entry = rotate(refresh_token)
        entries = store.load()
        entries[entry.team_id] = entry
        store.save(entries)
    return entry


def pick_team(entries: Mapping[str, TokenEntry], team: str | None) -> str:
    """``team`` when given (it must be stored), else the only stored team."""
    if team is not None:
        if team not in entries:
            raise NoToken(f"no configuration token stored for team {team}: run `slck app login`")
        return team
    if not entries:
        raise NoToken("no configuration token stored: run `slck app login`")
    if len(entries) > 1:
        raise NoToken(f"tokens are stored for several teams ({', '.join(sorted(entries))}): pass -T/--team")
    return next(iter(entries))


def fresh_token(store: TokenStore, team_id: str) -> TokenEntry:
    """``team_id``'s entry, rotated first (and the new pair stored) if its access token has under `ROTATE_MARGIN`
    seconds left. A definite refusal of the refresh token raises `TokenDead`."""
    with store.locked():
        entries = store.load()
        entry = entries.get(team_id)
        if entry is None:
            raise NoToken(f"no configuration token stored for team {team_id}: run `slck app login`")
        if entry.exp - _now() >= ROTATE_MARGIN:
            return entry
        try:
            new = rotate(entry.refresh_token)
        except SlackApiError as e:
            if e.definite:
                raise TokenDead(team_id, e.code) from e
            raise
        if new.team_id != team_id:
            raise RuntimeError(f"rotating {team_id}'s refresh token returned a token for {new.team_id}")
        entries[team_id] = new
        store.save(entries)
        return new


def fmt_exp(exp: int, now: float | None = None) -> str:
    """``2026-12-13T23:41Z (in 11h 58m)`` / ``… (expired 3m ago)``."""
    now = _now() if now is None else now
    when = datetime.fromtimestamp(exp, timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
    left = int(exp - now)
    h, m = abs(left) // 3600, abs(left) % 3600 // 60
    span = f"{h}h {m}m" if h else f"{m}m"
    return f"{when} (in {span})" if left >= 0 else f"{when} (expired {span} ago)"


# Header line


@dataclass(frozen=True)
class Header:
    """The manifest file's first line, ``# thrds-slack-app: APP_ID TEAM_ID``: which app the file configures."""
    app_id: str
    team_id: str

    def line(self) -> str:
        return f"{HEADER_PREFIX} {self.app_id} {self.team_id}"


def read_header(text: str) -> Header | None:
    first = text.split("\n", 1)[0]
    if not first.startswith(HEADER_PREFIX):
        return None
    parts = first[len(HEADER_PREFIX):].split()
    if len(parts) != 2:
        raise ValueError(f"malformed header line {first!r}: expected `{HEADER_PREFIX} APP_ID TEAM_ID`")
    return Header(*parts)


def with_header(text: str, header: Header) -> str:
    """``text`` with ``header`` as its first line: replacing a header line already there, else prepended."""
    if read_header(text) is not None:
        text = text.split("\n", 1)[1] if "\n" in text else ""
    return f"{header.line()}\n{text}"


@dataclass(frozen=True)
class ManifestFile:
    path: Path
    text: str
    header: Header | None
    manifest: dict

    @classmethod
    def read(cls, path: Path) -> ManifestFile:
        text = path.read_text()
        manifest = yaml.safe_load(text)
        if not isinstance(manifest, dict):
            raise ValueError(f"{path}: not a YAML mapping")
        return cls(path, text, read_header(text), manifest)


# YAML, normalizing, diffing


def dump(manifest: dict, *, sort_keys: bool) -> str:
    return yaml.safe_dump(manifest, sort_keys=sort_keys, allow_unicode=True, width=1_000_000)


def export_text(manifest: dict, header: Header) -> str:
    """A live manifest as a committable file: the header line, then YAML in Slack's key order."""
    return f"{header.line()}\n{dump(manifest, sort_keys=False)}"


def _parent(m: dict, path: tuple[str, ...]) -> dict | None:
    node = m
    for k in path[:-1]:
        node = node.get(k) if isinstance(node, dict) else None
    return node if isinstance(node, dict) else None


def normalize(manifest: dict) -> dict:
    """A copy without the `EXPORT_DEFAULTS` keys that hold their default, with the `SET_PATHS` lists sorted."""
    m = copy.deepcopy(manifest)
    for path, default in EXPORT_DEFAULTS.items():
        parent = _parent(m, path)
        if parent is not None and path[-1] in parent and parent[path[-1]] == default:
            del parent[path[-1]]
    for path in SET_PATHS:
        parent = _parent(m, path)
        if parent is not None and isinstance(parent.get(path[-1]), list):
            parent[path[-1]] = sorted(parent[path[-1]], key=str)
    return m


def diff(live: dict, local: dict, local_label: str) -> list[str]:
    """Unified diff (lines with their ``\\n``) from ``live`` to ``local``, both normalized and dumped with sorted
    keys. Empty when they match."""
    a = dump(normalize(live), sort_keys=True).splitlines(keepends=True)
    b = dump(normalize(local), sort_keys=True).splitlines(keepends=True)
    return list(unified_diff(a, b, "live", local_label))


def scope_changes(live: dict, local: dict) -> list[str]:
    """How ``local``'s OAuth scopes differ from ``live``'s, as ``bot +reactions:write`` / ``user -chat:write``
    entries. Only these need a reinstall: Slack's ``permissions_updated`` is also set by a redirect-URL change."""
    def scopes(m: dict, kind: str) -> set[str]:
        return set(((m.get("oauth_config") or {}).get("scopes") or {}).get(kind) or [])
    changes = []
    for kind in ("bot", "user"):
        old, new = scopes(live, kind), scopes(local, kind)
        changes += [f"{kind} +{s}" for s in sorted(new - old)] + [f"{kind} -{s}" for s in sorted(old - new)]
    return changes


# The manifest API


@dataclass(frozen=True)
class Problem:
    """One of an ``invalid_manifest``'s ``errors``: where (a JSON pointer) and what."""
    pointer: str
    message: str

    def __str__(self) -> str:
        return f"{self.pointer}: {self.message}"


def problems(e: SlackApiError) -> list[Problem]:
    errors = (e.response or {}).get("errors") or []
    return [Problem(p.get("pointer", ""), p.get("message", "")) for p in errors]


class AppClient:
    """The `apps.manifest.*` calls, with a configuration access token (`fresh_token`). Each sends the manifest as a
    JSON string in a form field, as the methods take it."""

    def __init__(self, token: str):
        self.token = token

    def _call(self, endpoint: str, data: dict[str, str]) -> dict:
        return api_request(endpoint, self.token, data, form=True)

    def export(self, app_id: str) -> dict:
        return self._call("apps.manifest.export", {"app_id": app_id})["manifest"]

    def validate(self, manifest: dict, app_id: str | None = None) -> list[Problem]:
        """Slack's problems with ``manifest`` (empty when it's valid)."""
        data = {"manifest": json.dumps(manifest)}
        if app_id is not None:
            data["app_id"] = app_id
        try:
            r = self._call("apps.manifest.validate", data)
        except SlackApiError as e:
            if e.code == "invalid_manifest":
                return problems(e)
            raise
        return [Problem(p.get("pointer", ""), p.get("message", "")) for p in r.get("errors") or []]

    def update(self, app_id: str, manifest: dict) -> None:
        """Replace the app's whole configuration with ``manifest``."""
        self._call("apps.manifest.update", {"app_id": app_id, "manifest": json.dumps(manifest)})

    def create(self, manifest: dict) -> tuple[str, AppCreds]:
        """The new app's ID and its client credentials, which `slck app install` needs. Not the response's signing
        secret or verification token (nothing here verifies requests from Slack), nor its ``oauth_authorize_url``
        (`install` builds its own, with the scopes and redirect it needs)."""
        r = self._call("apps.manifest.create", {"manifest": json.dumps(manifest)})
        c = r["credentials"]
        return r["app_id"], AppCreds(c["client_id"], c["client_secret"])

    def delete(self, app_id: str) -> None:
        """Delete the app for good: its installs and tokens go with it."""
        self._call("apps.manifest.delete", {"app_id": app_id})


def app_page(app_id: str, page: str) -> str:
    """An app settings page: ``general`` (Basic Information), ``oauth`` (OAuth & Permissions), ``install-on-team``."""
    return f"{APPS_URL}/{app_id}/{page}"
