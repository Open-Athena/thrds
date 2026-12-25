"""`slck app creds` / `install` and `create`'s next steps (`thrds/slack_app_install.py`; `specs/slack-app-install.md`),
against a faked Slack API, a fake browser that drives the real callback server over HTTP, and fake sink commands."""
from __future__ import annotations

import base64
import http.client
import json
import os
import socket
import stat
import subprocess
import threading
from collections.abc import Callable
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

import pytest

from tests.http_fakes import Resp, answer
from tests.test_slack_app import APP, CREATED, EXPORT, LOCAL, LOCAL_USER, TEAM, env, fake, run, seed, write_local  # noqa: F401 (env: a fixture)
from thrds.slack import SlackApiError, api_request
from thrds.slack_app import AppCreds, CredStore
from thrds.slack_app_install import Callback, InstallDenied, Sink, envrc_set, install_outputs

CLIENT_ID = "1234.5678"
SECRET = "0123456789abcdef0123456789abcdef"
BOT_TOKEN = "xoxb-1-2-BOTTOKENVALUE"
USER_TOKEN = "xoxp-1-2-3-USERTOKENVALUE"
HOOK_URL = "https://hooks.slack.com/services/T1/B1/HOOKSECRET"
BASIC = "Basic " + base64.b64encode(f"{CLIENT_ID}:{SECRET}".encode()).decode()

# HOME and the cwd in a temp dir, for every test: the stores and `.envrc` live there.
pytestmark = pytest.mark.usefixtures("env")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def live(port: int, bot=("channels:history", "chat:write"), user=(), redirect: bool = True) -> dict:
    """`EXPORT` with these scopes, listing the callback's redirect URL for ``port`` unless not ``redirect``."""
    m = json.loads(json.dumps(EXPORT))
    m["oauth_config"] = {
        **({"redirect_urls": [f"http://localhost:{port}/callback"]} if redirect else {}),
        "scopes": {**({"bot": list(bot)} if bot else {}), **({"user": list(user)} if user else {})},
    }
    return m


def store_creds() -> None:
    CredStore().put(APP, AppCreds(CLIENT_ID, SECRET))


class Browser:
    """`webbrowser.open`'s stand-in: records the URL, then (from a thread, as a browser would) sends the callback a
    request per query ``queries(state)`` returns, recording each response's status and body."""

    def __init__(self, port: int, queries: Callable[[str], list[dict]]):
        self.port = port
        self.queries = queries
        self.urls: list[str] = []
        self.responses: list[tuple[int, str]] = []
        self.thread: threading.Thread | None = None

    def open(self, url: str) -> bool:
        self.urls.append(url)
        state = parse_qs(urlsplit(url).query)["state"][0]

        def go():
            for q in self.queries(state):
                c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
                c.request("GET", "/callback?" + urlencode(q))
                r = c.getresponse()
                self.responses.append((r.status, r.read().decode()))
                c.close()

        self.thread = threading.Thread(target=go, daemon=True)
        self.thread.start()
        return True


class Runner:
    """`subprocess.run`'s stand-in for the sink commands: records argv and stdin; ``fail`` names tools that exit 1."""

    def __init__(self, fail: tuple[str, ...] = ()):
        self.fail = fail
        self.calls: list[tuple[list[str], str]] = []

    def __call__(self, argv, input=None, capture_output=False, text=False):
        self.calls.append((argv, input))
        code = 1 if argv[0] in self.fail else 0
        return subprocess.CompletedProcess(argv, code, "", f"{argv[0]}: refused\n" if code else "")


@pytest.fixture
def tools(monkeypatch) -> Runner:
    runner = Runner()
    monkeypatch.setattr("thrds.slack_app_install.subprocess.run", runner)
    monkeypatch.setattr("thrds.slack_app_install.shutil.which", lambda t: f"/bin/{t}" if t in ("pbcopy", "gh", "wrangler") else None)
    return runner


def access_reply(port: int, **extra) -> Callable[[dict], dict]:
    def reply(form: dict) -> dict:
        assert form == {"code": "CODE-1", "redirect_uri": f"http://localhost:{port}/callback"}
        return {"ok": True, "app_id": APP, "team": {"id": TEAM, "name": "T"}, "token_type": "bot", "access_token": BOT_TOKEN, "scope": "chat:write", **extra}
    return reply


def install(monkeypatch, port: int, *args: str, export: dict | None = None, queries=None, access=None):
    """Run `slck app install -p PORT ARGS` with the fake browser; returns (result, slack, browser)."""
    browser = Browser(port, queries or (lambda state: [{"state": state, "code": "CODE-1"}]))
    monkeypatch.setattr("thrds.slack_app_cli.webbrowser.open", browser.open)
    slack = fake(monkeypatch, {
        "apps.manifest.export": {"ok": True, "manifest": export if export is not None else live(port)},
        "oauth.v2.access": access or access_reply(port),
    })
    r = run("install", "-p", str(port), *args)
    if browser.thread is not None:
        browser.thread.join(5)
    return r, slack, browser


def no_secrets(*texts: str) -> None:
    for t in texts:
        for secret in (SECRET, BOT_TOKEN, USER_TOKEN, HOOK_URL, "CODE-1"):
            assert secret not in t


# The callback server, over real HTTP


def test_callback_ignores_a_wrong_state_and_returns_the_code():
    port = free_port()
    with Callback(port, "S") as cb:
        b = Browser(port, lambda _: [{"state": "WRONG", "code": "X"}, {"code": "X"}, {"state": "S", "code": "CODE-1"}])
        b.open("https://slack.com/oauth/v2/authorize?state=S")
        assert cb.wait(10) == "CODE-1"
    b.thread.join(5)
    assert [status for status, _ in b.responses] == [400, 400, 200]
    no_secrets(*(body for _, body in b.responses))


def test_callback_raises_on_cancel():
    port = free_port()
    with Callback(port, "S") as cb:
        Browser(port, lambda _: [{"state": "S", "error": "access_denied"}]).open("x?state=S")
        with pytest.raises(InstallDenied) as e:
            cb.wait(10)
    assert str(e.value) == "Slack redirected with error=access_denied (Cancel on the authorize page)"


def test_oauth_access_is_sent_once_with_basic_auth(monkeypatch):
    """A 5xx after a code exchange may have landed: no retry, whose `invalid_code` would hide what happened."""
    calls = []

    def urlopen(req, *a, **k):
        calls.append((req.full_url, req.get_header("Authorization"), req.data.decode()))
        return answer(req, Resp(b"oops", 502))

    monkeypatch.setattr("thrds._http.urllib.request.urlopen", urlopen)
    monkeypatch.setattr("thrds.slack.time.sleep", lambda s: None)
    with pytest.raises(SlackApiError) as e:
        api_request("oauth.v2.access", None, {"code": "CODE-1"}, basic=(CLIENT_ID, SECRET))
    assert e.value.code == "http_502"
    assert calls == [("https://slack.com/api/oauth.v2.access", BASIC, "code=CODE-1")]
    no_secrets(str(e.value))


# Sinks


def test_envrc_set_replaces_the_line_and_keeps_the_rest(tmp_path):
    p = tmp_path / ".envrc"
    p.write_text("source_up\nexport A=1\nexport SLACK_BOT_TOKEN=old  # the bot\nexport B=2")
    p.chmod(0o644)
    envrc_set(p, "SLACK_BOT_TOKEN", BOT_TOKEN)
    assert p.read_text() == f"source_up\nexport A=1\nexport SLACK_BOT_TOKEN={BOT_TOKEN}  # the bot\nexport B=2"
    assert stat.S_IMODE(os.stat(p).st_mode) == 0o600


def test_envrc_set_appends_a_missing_line(tmp_path):
    p = tmp_path / ".envrc"
    p.write_text("export A=1")
    envrc_set(p, "HOOK", HOOK_URL)
    assert p.read_text() == f"export A=1\nexport HOOK={HOOK_URL}\n"
    assert stat.S_IMODE(os.stat(p).st_mode) == 0o600


@pytest.mark.parametrize("spec, sink", [
    ("clipboard", Sink("clipboard")),
    ("envrc:VAR", Sink("envrc", "VAR", ".envrc")),
    ("envrc:VAR@~/c/x/.envrc", Sink("envrc", "VAR", "~/c/x/.envrc")),
    ("gh:NAME", Sink("gh", "NAME")),
    ("gh:NAME@o/r", Sink("gh", "NAME", "o/r")),
    ("wrangler:NAME", Sink("wrangler", "NAME")),
])
def test_sink_parse(spec: str, sink: Sink):
    assert Sink.parse(spec) == sink


@pytest.mark.parametrize("manifest, made", [
    ({"oauth_config": {"scopes": {"bot": ["incoming-webhook"]}}}, ["webhook"]),
    ({"oauth_config": {"scopes": {"bot": ["incoming-webhook", "chat:write"]}}}, ["webhook", "bot"]),
    ({"oauth_config": {"scopes": {"user": ["chat:write"], "bot": ["chat:write"]}}}, ["bot", "user"]),
    ({"oauth_config": {"scopes": {"user": ["chat:write"]}}}, ["user"]),
])
def test_install_outputs(manifest: dict, made: list[str]):
    assert install_outputs(manifest) == made


# `install`


def test_install_sends_each_value_on_stdin_and_names_none(monkeypatch, tools):
    seed()
    store_creds()
    write_local()
    Path(".envrc").write_text("export X=1\n")
    port = free_port()
    r, slack, browser = install(monkeypatch, port, "-o", "bot=envrc:SLACK_BOT_TOKEN", "-o", "bot=gh:SLACK_BOT_TOKEN@o/r")
    assert (r.exit_code, r.stdout.splitlines()) == (0, [
        f"installed app {APP} in {TEAM}",
        f"bot token (xoxb-…, {len(BOT_TOKEN)} chars): SLACK_BOT_TOKEN in .envrc, gh secret SLACK_BOT_TOKEN in o/r",
        "`direnv allow` to load the new .envrc",
    ])
    assert browser.urls == [r.stderr.splitlines()[1].strip()]
    url = urlsplit(browser.urls[0])
    q = parse_qs(url.query)
    assert (url.netloc, url.path, sorted(q)) == ("slack.com", "/oauth/v2/authorize", ["client_id", "redirect_uri", "scope", "state", "team"])
    assert (q["client_id"], q["scope"], q["redirect_uri"], q["team"]) == ([CLIENT_ID], ["channels:history,chat:write"], [f"http://localhost:{port}/callback"], [TEAM])
    assert [(c.endpoint, c.auth) for c in slack.calls] == [("apps.manifest.export", "Bearer xoxe.xoxp-OLD"), ("oauth.v2.access", BASIC)]
    assert tools.calls == [(["gh", "secret", "set", "SLACK_BOT_TOKEN", "-R", "o/r"], BOT_TOKEN)]
    assert Path(".envrc").read_text() == f"export X=1\nexport SLACK_BOT_TOKEN={BOT_TOKEN}\n"
    assert [status for status, _ in browser.responses] == [200]
    no_secrets(r.stdout, r.stderr, *(body for _, body in browser.responses))


def test_install_webhook_and_tokens_defaults_and_drops(monkeypatch, tools):
    """A webhook app with a user scope: `-o` for the webhook only. The user token is reported, not kept, and where
    to find it; a failing sink falls back to the clipboard."""
    seed()
    store_creds()
    write_local()
    port = free_port()
    hook = {"channel": "#alerts", "channel_id": "C0ALERTS", "configuration_url": "https://x.slack.com/services/B1", "url": HOOK_URL}
    tools.fail = ("wrangler",)
    r, slack, _ = install(
        monkeypatch, port, "-o", "webhook=wrangler:SLACK_WEBHOOK",
        export=live(port, bot=["incoming-webhook"], user=["chat:write"]),
        access=access_reply(port, incoming_webhook=hook, authed_user={"id": "U1", "access_token": USER_TOKEN, "token_type": "user"}),
    )
    assert (r.exit_code, r.stdout.splitlines()) == (0, [
        f"installed app {APP} in {TEAM}",
        "webhook for #alerts (C0ALERTS): clipboard, since wrangler secret SLACK_WEBHOOK failed (`wrangler secret put SLACK_WEBHOOK` exited 1: wrangler: refused)",
        f"bot token (xoxb-…, {len(BOT_TOKEN)} chars): made, not kept (no -o for it); it's on https://api.slack.com/apps/{APP}/oauth",
        f"user token (xoxp-…, {len(USER_TOKEN)} chars): made, not kept (no -o for it); it's on https://api.slack.com/apps/{APP}/oauth",
        f"Each install adds a webhook; earlier ones keep working, listed on https://api.slack.com/apps/{APP}/incoming-webhooks",
    ])
    assert tools.calls == [(["wrangler", "secret", "put", "SLACK_WEBHOOK"], HOOK_URL), (["pbcopy"], HOOK_URL)]
    no_secrets(r.stdout, r.stderr)


def test_install_one_value_goes_to_the_clipboard_by_default(monkeypatch, tools):
    seed()
    store_creds()
    write_local()
    port = free_port()
    r, _, _ = install(monkeypatch, port)
    assert (r.exit_code, r.stdout.splitlines()) == (0, [f"installed app {APP} in {TEAM}", f"bot token (xoxb-…, {len(BOT_TOKEN)} chars): clipboard"])
    assert tools.calls == [(["pbcopy"], BOT_TOKEN)]


def test_install_refuses_a_token_for_another_team(monkeypatch, tools):
    seed()
    store_creds()
    write_local()
    port = free_port()
    r, _, _ = install(monkeypatch, port, access=lambda form: {"ok": True, "team": {"id": "T0OTHER"}, "token_type": "bot", "access_token": BOT_TOKEN})
    assert (r.exit_code, r.stderr.splitlines()[-1]) == (1, f"Error: Slack installed the app on T0OTHER, not {TEAM}: nothing was kept. Sign the browser in to the right workspace, and run `slck app install` again")
    assert tools.calls == []


@pytest.mark.parametrize("error, what", [("bad_client_secret", "secret"), ("invalid_client_id", "ID")])
def test_install_with_refused_creds_says_how_to_fix_them(monkeypatch, tools, error: str, what: str):
    seed()
    store_creds()
    write_local()
    port = free_port()
    r, _, _ = install(monkeypatch, port, access=lambda form: {"ok": False, "error": error})
    assert (r.exit_code, r.stderr.splitlines()[-1]) == (1, f"Error: Slack refused app {APP}'s stored client {what} ({error}): store the right pair with `slck app creds -a {APP}`, then run `slck app install` again")
    assert tools.calls == []


def test_install_cancelled(monkeypatch, tools):
    seed()
    store_creds()
    write_local()
    port = free_port()
    r, slack, _ = install(monkeypatch, port, queries=lambda state: [{"state": state, "error": "access_denied"}])
    assert (r.exit_code, r.stderr.splitlines()[-1]) == (1, "Error: Slack redirected with error=access_denied (Cancel on the authorize page)")
    assert slack.endpoints == ["apps.manifest.export"]


@pytest.mark.parametrize("args, creds, error", [
    ((), False, f"Error: no client credentials stored for app {APP}: run `slck app creds`"),
    (("-o", "bot"), True, "Error: -o 'bot': expected KIND=SINK, KIND one of webhook, bot, user"),
    (("-o", "bot=s3:X"), True, "Error: unknown sink 's3:X': expected clipboard, envrc:VAR[@FILE], gh:NAME[@OWNER/REPO] or wrangler:NAME"),
], ids=["no-creds", "no-sink", "bad-sink"])
def test_install_fails_before_any_call(monkeypatch, tools, args, creds: bool, error: str):
    seed()
    if creds:
        store_creds()
    write_local()
    r, slack, browser = install(monkeypatch, free_port(), *args)
    assert (r.exit_code, r.stderr) == (1, f"{error}\n")
    assert (slack.calls, browser.urls) == ([], [])


@pytest.mark.parametrize("args, export_kw, error", [
    (("-o", "user=clipboard"), {}, "Error: -o user: the app's scopes make only bot"),
    ((), {"bot": ["incoming-webhook", "chat:write"]}, "Error: installing makes 2 values (webhook, bot): say where each goes, with -o KIND=SINK"),
    (("-o", "bot=wrangler:X@y"), {}, "Error: sink 'wrangler:X@y': wrangler takes no @target (it uses the cwd's project)"),
], ids=["unmade-kind", "several-no-o", "wrangler-target"])
def test_install_fails_before_the_browser(monkeypatch, tools, args, export_kw, error: str):
    seed()
    store_creds()
    write_local()
    port = free_port()
    r, _, browser = install(monkeypatch, port, *args, export=live(port, **export_kw))
    assert (r.exit_code, r.stderr) == (1, f"{error}\n")
    assert browser.urls == []


def test_install_says_when_the_port_is_taken(monkeypatch, tools):
    seed()
    store_creds()
    write_local()
    port = free_port()
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", port))
        taken.listen()
        r, _, browser = install(monkeypatch, port)
    assert (r.exit_code, r.stderr) == (1, f"Error: can't listen on 127.0.0.1:{port} (Address already in use): free it, or pass -p with another port the app lists\n")
    assert browser.urls == []


def test_install_names_the_missing_redirect_url(monkeypatch, tools):
    seed()
    store_creds()
    write_local()
    port = free_port()
    r, slack, browser = install(monkeypatch, port, export=live(port, redirect=False))
    assert (r.exit_code, r.stderr.splitlines()) == (1, [
        f"Error: app {APP} doesn't list http://localhost:{port}/callback as a redirect URL. Add it to the manifest:",
        "  oauth_config:",
        "    redirect_urls:",
        f"      - http://localhost:{port}/callback",
        "then `slck app apply`",
    ])
    assert (slack.endpoints, browser.urls) == (["apps.manifest.export"], [])


# `creds`


@pytest.mark.parametrize("error", ["token_rotation_not_enabled", "invalid_token"])
def test_creds_from_stdin_checks_the_client_id_then_stores(monkeypatch, error: str):
    write_local()
    slack = fake(monkeypatch, {"oauth.v2.exchange": {"ok": False, "error": error}})
    r = run("creds", "-s", "-c", CLIENT_ID, input=f"{SECRET}\n")
    assert (r.exit_code, r.stdout) == (0, f"stored app {APP}'s client ID and secret ({len(SECRET)} chars); Slack knows the client ID, and `slck app install` will test the secret\n")
    assert [(c.endpoint, c.auth, c.args, c.encoding) for c in slack.calls] == [
        ("oauth.v2.exchange", None, {"client_id": CLIENT_ID, "client_secret": SECRET, "token": "xoxb-thrds-client-id-check"}, "form"),
    ]
    assert CredStore().load() == {APP: AppCreds(CLIENT_ID, SECRET)}
    assert stat.S_IMODE(os.stat(CredStore().path).st_mode) == 0o600
    no_secrets(r.stdout, r.stderr)


@pytest.mark.parametrize("error, message", [
    ("bad_client_secret", "Slack refused that client secret for that client ID"),
    ("invalid_client_id", "Slack doesn't know that client ID"),
])
def test_creds_refused_stores_nothing(monkeypatch, error: str, message: str):
    fake(monkeypatch, {"oauth.v2.exchange": {"ok": False, "error": error}})
    r = run("creds", "-a", APP, "-s", "-c", CLIENT_ID, input=SECRET)
    assert (r.exit_code, r.stderr) == (1, f"Error: {message}\n")
    assert CredStore().load() == {}


def test_creds_stdin_needs_the_client_id(monkeypatch):
    slack = fake(monkeypatch, {})
    r = run("creds", "-a", APP, "-s", input=SECRET)
    assert (r.exit_code, r.stderr.splitlines()[-1]) == (2, "Error: -s reads the secret from stdin, so pass the client ID with -c")
    assert slack.calls == []


# `create`


REDIRECT = "  redirect_urls:\n    - http://localhost:29382/callback\n"


def manifest_with(scopes: str, redirect: bool = False) -> str:
    """`LOCAL` with ``scopes`` (YAML under `oauth_config.scopes`) instead of its own."""
    head, rest = LOCAL.split("oauth_config:\n", 1)
    tail = rest[rest.index("settings:"):]
    return f"{head}oauth_config:\n{REDIRECT if redirect else ''}  scopes:\n{scopes}{tail}"


BY_HAND = [
    "Next, by hand (no API for these):",
    f"  1. Install it, with the Install button on OAuth & Permissions: https://api.slack.com/apps/{APP}/oauth",
]
ICON = f"Upload the icon (manifests have none) under Display Information: https://api.slack.com/apps/{APP}/general"
OR_REDIRECT = "Or add http://localhost:29382/callback to the manifest's oauth_config.redirect_urls and `slck app apply`; then `slck app install` does the install and the copying."


@pytest.mark.parametrize("text, steps", [
    (manifest_with("    bot:\n      - incoming-webhook\n"), [
        *BY_HAND,
        f"  2. Copy the webhook URL from Incoming Webhooks: https://api.slack.com/apps/{APP}/incoming-webhooks",
        f"  3. {ICON}",
        OR_REDIRECT,
    ]),
    (manifest_with("    bot:\n      - incoming-webhook\n      - chat:write\n"), [
        *BY_HAND,
        f"  2. Copy the webhook URL from Incoming Webhooks: https://api.slack.com/apps/{APP}/incoming-webhooks",
        "  3. Copy the Bot User OAuth Token from OAuth & Permissions",
        f"  4. {ICON}",
        OR_REDIRECT,
    ]),
    (LOCAL_USER, [*BY_HAND, "  2. Copy the Bot User OAuth Token and the User OAuth Token from OAuth & Permissions", f"  3. {ICON}", OR_REDIRECT]),
    (manifest_with("    user:\n      - chat:write\n"), [*BY_HAND, "  2. Copy the User OAuth Token from OAuth & Permissions", f"  3. {ICON}", OR_REDIRECT]),
    (manifest_with("    bot:\n      - incoming-webhook\n", redirect=True), [
        "Next:",
        "  1. `slck app install -o webhook=SINK` installs it and sends the webhook URL where each -o says (`slck app install --help` lists the sinks).",
        f"     Or by hand: install it, with the Install button on OAuth & Permissions: https://api.slack.com/apps/{APP}/oauth; then copy the webhook URL from Incoming Webhooks: https://api.slack.com/apps/{APP}/incoming-webhooks.",
        f"  2. {ICON}",
    ]),
], ids=["webhook", "webhook-and-bot", "user-and-bot", "user", "webhook-with-redirect"])
def test_create_keeps_the_credentials_and_prints_next_steps(monkeypatch, text: str, steps: list[str]):
    seed()
    path = write_local(header=False, text=text)
    slack = fake(monkeypatch, {"apps.manifest.create": CREATED})
    r = run("create")
    assert (r.exit_code, r.stdout.splitlines()) == (0, [
        f"created app {APP} in {TEAM}",
        "kept its client ID and secret, for `slck app install`",
        "wrote the header line to slack-manifest.yml",
        *steps,
    ])
    assert path.read_text() == f"# thrds-slack-app: {APP} {TEAM}\n{text}"
    assert slack.endpoints == ["apps.manifest.create"]
    assert CredStore().load() == {APP: AppCreds("1.2", "CLIENT-SECRET")}
    assert stat.S_IMODE(os.stat(CredStore().path).st_mode) == 0o600
    for secret in ("CLIENT-SECRET", "SIGNING-SECRET", "VERIFICATION-TOKEN"):
        assert secret not in r.stdout + r.stderr
