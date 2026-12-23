"""Installing a Slack app through its OAuth flow (`slck app install`): a callback on ``http://localhost:<port>``, the
`oauth.v2.access` exchange, and the sinks each value the install makes goes to. Design:
`specs/slack-app-install.md`.

The install makes up to three values: an incoming webhook URL (bot scope ``incoming-webhook``), a bot token and a user
token. Each is a secret. None is ever printed, logged, put in argv, or kept in a ``repr``; the summary names each one
by its prefix and length.
"""
from __future__ import annotations

import os
import re
import shlex
import shutil
import subprocess
import tempfile
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

from .slack import SlackApiError, api_request
from .slack_app import AppCreds, app_page

# The callback's port. Every app's manifest lists the same redirect URL, so it's fixed; `-p` picks another, which
# must be listed too. Slack accepts `http://localhost` for an app with PKCE off (`specs/slack-app-install.md`, Phase 0).
DEFAULT_PORT = 29382
AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize"
# Slack's codes expire after 10 minutes, so waiting longer for one is pointless.
CALLBACK_TIMEOUT = 600.0
KINDS = ("webhook", "bot", "user")
# What `check_client_id` sends as the token to exchange: it can't be a real one.
CHECK_TOKEN = "xoxb-thrds-client-id-check"


def redirect_uri(port: int) -> str:
    return f"http://localhost:{port}/callback"


def _scopes(manifest: dict) -> dict[str, list[str]]:
    return ((manifest.get("oauth_config") or {}).get("scopes") or {})


def install_outputs(manifest: dict) -> list[str]:
    """What installing ``manifest``'s app makes, of `KINDS`: a webhook URL for bot scope ``incoming-webhook``, a bot
    token for any other bot scope, a user token for any user scope. (Slack also returns a bot token whose only scope
    is ``incoming-webhook``; it can do nothing a webhook URL can't, so it isn't counted.)"""
    scopes = _scopes(manifest)
    bot, user = scopes.get("bot") or [], scopes.get("user") or []
    return [
        kind for kind, made in (
            ("webhook", "incoming-webhook" in bot),
            ("bot", any(s != "incoming-webhook" for s in bot)),
            ("user", bool(user)),
        ) if made
    ]


def missing_redirect(live: dict, port: int) -> list[str]:
    """The manifest lines to add when the live app lacks the callback's redirect URL; empty when it has it. Slack
    enforces the live app's list, so that's the one checked."""
    url = redirect_uri(port)
    if url in ((live.get("oauth_config") or {}).get("redirect_urls") or []):
        return []
    return ["oauth_config:", "  redirect_urls:", f"    - {url}"]


def authorize_url(client_id: str, manifest: dict, port: int, state: str, team_id: str) -> str:
    """Slack's authorize page for ``manifest``'s scopes. ``team`` is a hint Slack may drop (a browser signed in to
    another workspace), so the exchange checks the team it installed on. Nothing in it is secret."""
    scopes = _scopes(manifest)
    params = {"client_id": client_id}
    if scopes.get("bot"):
        params["scope"] = ",".join(scopes["bot"])
    if scopes.get("user"):
        params["user_scope"] = ",".join(scopes["user"])
    params |= {"redirect_uri": redirect_uri(port), "state": state, "team": team_id}
    return f"{AUTHORIZE_URL}?{urlencode(params)}"


# The callback


class InstallDenied(RuntimeError):
    """Slack redirected with ``error=…`` (``access_denied``: Cancel on the authorize page)."""

    def __init__(self, error: str):
        super().__init__(f"Slack redirected with error={error}" + (" (Cancel on the authorize page)" if error == "access_denied" else ""))
        self.error = error


class CallbackTimeout(TimeoutError):
    pass


_DONE_PAGE = "<!DOCTYPE html><title>thrds</title><p>Slack sent the install back to <code>slck app install</code>. Back to the terminal.</p>\n"
_ERROR_PAGE = "<!DOCTYPE html><title>thrds</title><p>Slack sent back error={}. Back to the terminal.</p>\n"


class Callback:
    """A one-shot HTTP server on ``127.0.0.1:port`` that waits for Slack's redirect to ``/callback``. Bound at
    construction, so a port in use fails before anything opens. A request with the wrong ``state`` (or path) gets a
    400 and the wait goes on; ``error=…`` raises `InstallDenied`; a ``code`` is returned. The pages it serves never
    hold the code."""

    def __init__(self, port: int, state: str):
        self.state = state
        self.result: tuple[str, str] | None = None  # ("code", value) / ("error", value)
        callback = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                u = urlsplit(self.path)
                q = {k: v[0] for k, v in parse_qs(u.query).items()}
                if u.path != "/callback" or q.get("state") != callback.state:
                    self._reply(400, "<!DOCTYPE html><p>Not the request <code>slck app install</code> is waiting for.</p>\n")
                    return
                if "error" in q:
                    callback.result = ("error", q["error"])
                    self._reply(200, _ERROR_PAGE.format(re.sub(r"[^\w.-]", "", q["error"])))
                elif "code" in q:
                    callback.result = ("code", q["code"])
                    self._reply(200, _DONE_PAGE)
                else:
                    self._reply(400, "<!DOCTYPE html><p>No code or error.</p>\n")

            def _reply(self, status: int, page: str) -> None:
                body = page.encode()
                self.send_response(status)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args) -> None:  # the request line holds the code
                pass

        self.server = HTTPServer(("127.0.0.1", port), Handler)
        self.server.timeout = 0.5

    @property
    def port(self) -> int:
        return self.server.server_address[1]

    def wait(self, timeout: float = CALLBACK_TIMEOUT) -> str:
        end = time.monotonic() + timeout
        while self.result is None:
            if time.monotonic() >= end:
                raise CallbackTimeout(f"no redirect from Slack within {timeout / 60:g} minutes: run `slck app install` again")
            self.server.handle_request()
        kind, value = self.result
        if kind == "error":
            raise InstallDenied(value)
        return value

    def close(self) -> None:
        self.server.server_close()

    def __enter__(self) -> Callback:
        return self

    def __exit__(self, *exc) -> None:
        self.close()


# The exchange


def oauth_access(creds: AppCreds, code: str, redirect: str | None) -> dict:
    """`oauth.v2.access`: the client credentials as HTTP Basic auth (Slack's recommendation; it keeps the secret out
    of the body), ``code`` and the ``redirect_uri`` the authorize step sent."""
    data = {"code": code} | ({"redirect_uri": redirect} if redirect is not None else {})
    return api_request("oauth.v2.access", None, data, form=True, basic=(creds.client_id, creds.client_secret))


def check_client_id(creds: AppCreds) -> None:
    """Raise `ValueError` if Slack doesn't know ``creds.client_id``. Only a real install's code exchange tests a
    client secret: given a made-up code, `oauth.v2.access` answers ``invalid_code`` whatever the client (seen live
    2026-12-23). `oauth.v2.exchange` looks the client ID up before the token, so a made-up token gets
    ``invalid_client_id`` for an unknown one, and ``token_rotation_not_enabled`` (or, for an app with rotation,
    ``invalid_token``) for a known one. It takes the client only in the form body, not as Basic auth."""
    data = {"client_id": creds.client_id, "client_secret": creds.client_secret, "token": CHECK_TOKEN}
    try:
        api_request("oauth.v2.exchange", None, data, form=True)
    except SlackApiError as e:
        if e.code in ("token_rotation_not_enabled", "invalid_token"):
            return
        if e.code == "invalid_client_id":
            raise ValueError("Slack doesn't know that client ID") from e
        if e.code == "bad_client_secret":
            raise ValueError("Slack refused that client secret for that client ID") from e
        raise
    raise RuntimeError(f"oauth.v2.exchange accepted the token {CHECK_TOKEN!r}")


@dataclass(frozen=True)
class Webhook:
    url: str = field(repr=False)
    channel: str
    channel_id: str


@dataclass(frozen=True)
class Installed:
    """What `oauth.v2.access` returned, by kind. The secrets stay out of ``repr``."""
    team_id: str
    webhook: Webhook | None = None
    bot_token: str | None = field(default=None, repr=False)
    user_token: str | None = field(default=None, repr=False)

    @classmethod
    def parse(cls, r: Mapping) -> Installed:
        hook = r.get("incoming_webhook")
        return cls(
            team_id=(r.get("team") or {}).get("id", ""),
            webhook=Webhook(hook["url"], hook.get("channel", ""), hook.get("channel_id", "")) if hook else None,
            bot_token=r.get("access_token") if r.get("token_type") == "bot" else None,
            user_token=(r.get("authed_user") or {}).get("access_token"),
        )

    def values(self) -> dict[str, str]:
        """``{kind: value}`` for each value present, in `KINDS` order."""
        found = {"webhook": self.webhook.url if self.webhook else None, "bot": self.bot_token, "user": self.user_token}
        return {k: v for k, v in found.items() if v}

    def label(self, kind: str) -> str:
        """How the summary names a value without showing it."""
        if kind == "webhook":
            assert self.webhook is not None
            return f"webhook for {self.webhook.channel} ({self.webhook.channel_id})"
        value = self.values()[kind]
        return f"{kind} token ({value[:5]}…, {len(value)} chars)"


# Sinks


class SinkError(RuntimeError):
    pass


def clipboard_cmd() -> list[str] | None:
    for cmd in (["pbcopy"], ["wl-copy"], ["xclip", "-selection", "clipboard"]):
        if shutil.which(cmd[0]):
            return cmd
    return None


def run_with_input(argv: Sequence[str], value: str) -> None:
    """Run ``argv`` with ``value`` on stdin (never in argv). Its output is kept, not shown; a failure raises
    `SinkError` naming the exit code and the last line it wrote to stderr."""
    p = subprocess.run(list(argv), input=value, capture_output=True, text=True)
    if p.returncode != 0:
        last = (p.stderr or p.stdout).strip().splitlines()[-1:] or [""]
        raise SinkError(f"`{shlex.join(argv)}` exited {p.returncode}" + (f": {last[0]}" if last[0] else ""))


def _envrc_re(name: str) -> re.Pattern:
    return re.compile(rf"^(?P<lead>[ \t]*(?:export[ \t]+)?){re.escape(name)}=(?P<value>\"[^\"]*\"|'[^']*'|\S*)(?P<tail>[ \t]+#.*)?$")


def envrc_set(path: Path, name: str, value: str) -> None:
    """Set ``name`` in the env file at ``path``: replace its one ``[export ]NAME=…`` line (keeping a trailing
    comment), or append ``export NAME=…``. Every other line is kept byte for byte. The write is atomic and leaves the
    file at mode 600."""
    text = path.read_text() if path.exists() else ""
    lines = text.splitlines(keepends=True)
    pat = _envrc_re(name)
    hits = [i for i, line in enumerate(lines) if pat.match(line.rstrip("\n"))]
    if len(hits) > 1:
        raise SinkError(f"{path} sets {name} on {len(hits)} lines; leave one")
    assignment = f"{name}={shlex.quote(value)}"
    if hits:
        m = pat.match(lines[hits[0]].rstrip("\n"))
        assert m is not None
        lines[hits[0]] = f"{m['lead']}{assignment}{m['tail'] or ''}\n"
    else:
        if lines and not lines[-1].endswith("\n"):
            lines[-1] += "\n"
        lines.append(f"export {assignment}\n")
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            f.write("".join(lines))
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


@dataclass(frozen=True)
class Sink:
    """Where one value goes: ``clipboard``, ``envrc:VAR[@FILE]``, ``gh:NAME[@OWNER/REPO]`` or ``wrangler:NAME``."""
    type: str
    name: str | None = None
    target: str | None = None  # envrc: the file; gh: the repo

    @classmethod
    def parse(cls, spec: str) -> Sink:
        if spec == "clipboard":
            return cls("clipboard")
        type_, sep, rest = spec.partition(":")
        if not sep or type_ not in ("envrc", "gh", "wrangler") or not rest:
            raise ValueError(f"unknown sink {spec!r}: expected clipboard, envrc:VAR[@FILE], gh:NAME[@OWNER/REPO] or wrangler:NAME")
        name, _, target = rest.partition("@")
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
            raise ValueError(f"sink {spec!r}: {name!r} isn't a variable or secret name")
        if type_ == "wrangler" and target:
            raise ValueError(f"sink {spec!r}: wrangler takes no @target (it uses the cwd's project)")
        if type_ == "gh" and target and not re.fullmatch(r"[\w.-]+/[\w.-]+", target):
            raise ValueError(f"sink {spec!r}: {target!r} isn't OWNER/REPO")
        return cls(type_, name, target or (".envrc" if type_ == "envrc" else None))

    def describe(self) -> str:
        if self.type == "clipboard":
            return "clipboard"
        if self.type == "envrc":
            return f"{self.name} in {self.target}"
        if self.type == "gh":
            return f"gh secret {self.name}" + (f" in {self.target}" if self.target else "")
        return f"wrangler secret {self.name}"

    def argv(self) -> list[str]:
        if self.type == "clipboard":
            cmd = clipboard_cmd()
            if cmd is None:
                raise SinkError("no clipboard tool (pbcopy, wl-copy or xclip)")
            return cmd
        if self.type == "gh":
            return ["gh", "secret", "set", str(self.name), *(["-R", self.target] if self.target else [])]
        if self.type == "wrangler":
            return ["wrangler", "secret", "put", str(self.name)]
        raise ValueError(f"{self.type} sinks run no command")

    def check(self) -> None:
        """What can be checked before the install: the tool is there, and an env file has at most one line to
        replace, in a dir that exists."""
        if self.type == "envrc":
            path = Path(str(self.target)).expanduser()
            if not path.parent.is_dir():
                raise SinkError(f"{self.describe()}: no directory {path.parent}")
            if path.exists():
                hits = [ln for ln in path.read_text().splitlines() if _envrc_re(str(self.name)).match(ln)]
                if len(hits) > 1:
                    raise SinkError(f"{path} sets {self.name} on {len(hits)} lines; leave one")
            return
        tool = self.argv()[0]
        if not shutil.which(tool):
            raise SinkError(f"{self.describe()}: `{tool}` isn't on PATH")

    def send(self, value: str) -> None:
        if self.type == "envrc":
            envrc_set(Path(str(self.target)).expanduser(), str(self.name), value)
        else:
            run_with_input(self.argv(), value)


def parse_outputs(specs: Sequence[str]) -> dict[str, list[Sink]]:
    """``-o KIND=SINK`` options as ``{kind: [sink, …]}``, in the order given."""
    out: dict[str, list[Sink]] = {}
    for spec in specs:
        kind, sep, sink = spec.partition("=")
        if not sep or kind not in KINDS:
            raise ValueError(f"-o {spec!r}: expected KIND=SINK, KIND one of {', '.join(KINDS)}")
        out.setdefault(kind, []).append(Sink.parse(sink))
    return out


def plan_outputs(outputs: dict[str, list[Sink]], expected: Sequence[str]) -> dict[str, list[Sink]]:
    """Check ``outputs`` against what the install will make. With none given and one value expected, that one goes
    to the clipboard; with several expected, each needs its own ``-o``, so it's an error to give none."""
    if not expected:
        raise ValueError("the app has no scopes: installing it makes nothing to keep")
    if not outputs:
        if len(expected) == 1:
            return {expected[0]: [Sink("clipboard")]}
        raise ValueError(f"installing makes {len(expected)} values ({', '.join(expected)}): say where each goes, with -o KIND=SINK")
    unmade = [k for k in outputs if k not in expected]
    if unmade:
        raise ValueError(f"-o {', '.join(unmade)}: the app's scopes make only {', '.join(expected)}")
    return outputs


def where_to_find(kind: str, app_id: str) -> str:
    """The settings page that lists a value the install made, for one that wasn't kept."""
    return app_page(app_id, "incoming-webhooks") if kind == "webhook" else app_page(app_id, "oauth")


def deliver(installed: Installed, outputs: dict[str, list[Sink]], app_id: str) -> list[str]:
    """Send each value to its sinks; returns the summary, one line per value, naming none. A sink that fails gets the
    value copied to the clipboard instead, if it can be; a value no ``-o`` asked for is reported, not kept."""
    lines = []
    for kind, value in installed.values().items():
        label = installed.label(kind)
        sinks = outputs.get(kind)
        if not sinks:
            lines.append(f"{label}: made, not kept (no -o for it); it's on {where_to_find(kind, app_id)}")
            continue
        done = []
        for sink in sinks:
            try:
                sink.send(value)
                done.append(sink.describe())
            except (SinkError, OSError) as e:
                try:
                    Sink("clipboard").send(value)
                    done.append(f"clipboard, since {sink.describe()} failed ({e})")
                except (SinkError, OSError) as e2:
                    done.append(f"NOT {sink.describe()} ({e}), nor the clipboard ({e2}); it's on {where_to_find(kind, app_id)}")
        lines.append(f"{label}: {', '.join(done)}")
    return lines
