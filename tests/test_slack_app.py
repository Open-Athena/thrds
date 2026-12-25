"""`slck app …` (`thrds/slack_app.py`, `thrds/slack_app_cli.py`): token store and rotation, the manifest header line,
normalized diffs, and each verb against a faked Slack API (`specs/done/slack-app-manifests.md`)."""
from __future__ import annotations

import fcntl
import json
import os
import stat
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qsl

import pytest
import yaml
from click.testing import CliRunner

from tests.http_fakes import Resp
from thrds import slack_app
from thrds.cli import slack_cli
from thrds.slack_app import (
    Header,
    TokenDead,
    TokenEntry,
    TokenStore,
    diff,
    fresh_token,
    read_header,
    scope_changes,
    with_header,
)

T0 = 1797100000  # 2026-12-12T18:26Z
TEAM = "T0000000001"
USER = "U0000000001"
APP = "A0000000001"

# A live app's export (`slck app export`, 2026-12-13): Slack fills in `pkce_enabled`, `is_mcp_enabled` and
# `app_level_token_rotation_enabled`, all false, and sends no `_metadata`.
EXPORT = json.loads((Path(__file__).parent / "fixtures" / "slack-app" / "path-data-export.json").read_text())

# The committed manifest `EXPORT` came from: scopes in another order, with comments, without the defaults the
# export fills in.
LOCAL = """\
# Notifications for the PATH ridership data.
display_information:
  name: PATH Data
  description: PATH ridership data updates from pa.hccs.dev
  background_color: "#1a1a2e"
features:
  bot_user:
    display_name: PATH Data
    always_online: true
oauth_config:
  scopes:
    bot:
      - channels:history  # read poll threads
      - chat:write
      - chat:write.customize
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
"""


@dataclass
class Call:
    endpoint: str
    auth: str | None
    args: dict
    encoding: str = "form"  # The body's: "form" or "json".


class FakeSlack:
    """Answers `urlopen` by endpoint: ``replies[endpoint]`` is a response dict, or a function of the arguments."""

    def __init__(self, replies: dict[str, dict | Callable[[dict], dict]]):
        self.replies = replies
        self.calls: list[Call] = []

    def urlopen(self, req, *a, **k):
        endpoint = req.full_url.rsplit("/", 1)[1]
        body = req.data.decode() if req.data else ""
        if (req.get_header("Content-type") or "").startswith("application/json"):
            args, encoding = (json.loads(body) if body else {}), "json"
        else:
            args, encoding = dict(parse_qsl(body)), "form"
        self.calls.append(Call(endpoint, req.get_header("Authorization"), args, encoding))
        reply = self.replies[endpoint]
        return Resp(json.dumps(reply(args) if callable(reply) else reply).encode())

    @property
    def endpoints(self) -> list[str]:
        return [c.endpoint for c in self.calls]


def rotated(form: dict) -> dict:
    assert form == {"refresh_token": "xoxe-1-OLD"}
    return {
        "ok": True,
        "token": "xoxe.xoxp-NEW",
        "refresh_token": "xoxe-1-NEW",
        "team_id": TEAM,
        "user_id": USER,
        "iat": T0,
        "exp": T0 + 43200,
    }


@pytest.fixture
def env(tmp_path, monkeypatch):
    """HOME and cwd in ``tmp_path``, the clock at `T0`; returns the token store's path."""
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(slack_app, "_now", lambda: T0)
    monkeypatch.setattr("thrds.slack.time.sleep", lambda s: None)
    return tmp_path / "home" / ".config" / "thrds" / "slack-app-tokens.json"


def fake(monkeypatch, replies) -> FakeSlack:
    f = FakeSlack(replies)
    monkeypatch.setattr("thrds._http.urllib.request.urlopen", f.urlopen)
    return f


def seed(exp: int = T0 + 3600) -> None:
    TokenStore().save({TEAM: TokenEntry(TEAM, USER, "xoxe.xoxp-OLD", "xoxe-1-OLD", exp)})


def stored(path: Path) -> dict:
    return json.loads(path.read_text())


def mode(path: Path) -> int:
    return stat.S_IMODE(os.stat(path).st_mode)


def run(*args: str, input: str | None = None):
    return CliRunner().invoke(slack_cli, ["app", *args], input=input)


# Token store and rotation


def test_expiring_entry_rotates_once_and_stores_the_new_pair(env, monkeypatch):
    seed(exp=T0 + 200)
    slack = fake(monkeypatch, {"tooling.tokens.rotate": rotated})
    entry = fresh_token(TokenStore(), TEAM)
    assert entry == TokenEntry(TEAM, USER, "xoxe.xoxp-NEW", "xoxe-1-NEW", T0 + 43200)
    assert slack.calls == [Call("tooling.tokens.rotate", None, {"refresh_token": "xoxe-1-OLD"})]
    assert stored(env) == {TEAM: {"user_id": USER, "token": "xoxe.xoxp-NEW", "refresh_token": "xoxe-1-NEW", "exp": T0 + 43200}}
    assert (mode(env), mode(env.parent)) == (0o600, 0o700)


def test_fresh_entry_does_not_rotate(env, monkeypatch):
    seed(exp=T0 + 300)
    slack = fake(monkeypatch, {})
    assert fresh_token(TokenStore(), TEAM).token == "xoxe.xoxp-OLD"
    assert slack.calls == []


def test_rotate_and_write_happen_under_the_lock(env, monkeypatch):
    seed(exp=T0)
    store = TokenStore()

    def held() -> bool:
        fd = os.open(store.lock_path, os.O_RDWR)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
        finally:
            os.close(fd)
        return False

    seen: list[tuple[str, bool]] = []
    fake(monkeypatch, {"tooling.tokens.rotate": lambda form: (seen.append(("rotate", held())), rotated(form))[1]})
    real_replace = os.replace
    monkeypatch.setattr("thrds.slack_app.os.replace", lambda a, b: (seen.append(("write", held())), real_replace(a, b))[1])
    fresh_token(store, TEAM)
    assert seen == [("rotate", True), ("write", True)]
    assert held() is False


def test_refused_refresh_token_is_dead(env, monkeypatch):
    seed(exp=T0)
    fake(monkeypatch, {"tooling.tokens.rotate": {"ok": False, "error": "invalid_refresh_token"}})
    with pytest.raises(TokenDead) as e:
        fresh_token(TokenStore(), TEAM)
    assert str(e.value) == (
        f"the stored configuration token for {TEAM} is dead (invalid_refresh_token): generate a new one under "
        '"Your App Configuration Tokens" at https://api.slack.com/apps, then run `slck app login`'
    )
    assert stored(env)[TEAM]["refresh_token"] == "xoxe-1-OLD"


# `login`, `status`


def test_login_from_stdin_stores_and_prints_no_token(env, monkeypatch):
    slack = fake(monkeypatch, {"tooling.tokens.rotate": rotated})
    r = run("login", "-s", input="xoxe-1-OLD\n")
    assert (r.exit_code, r.stdout, r.stderr) == (
        0, f"{TEAM}: user {USER}, access token expires 2026-12-13T06:26Z (in 12h 0m)\n", "",
    )
    assert slack.endpoints == ["tooling.tokens.rotate"]
    assert stored(env) == {TEAM: {"user_id": USER, "token": "xoxe.xoxp-NEW", "refresh_token": "xoxe-1-NEW", "exp": T0 + 43200}}
    assert mode(env) == 0o600


def test_login_rejects_the_access_token(env, monkeypatch):
    slack = fake(monkeypatch, {})
    r = run("login", "-s", input="xoxe.xoxp-1-ACCESS\n")
    assert (r.exit_code, r.stdout, r.stderr) == (
        1, "", "Error: that's the access token: give the refresh token (`xoxe-…`), shown below it\n",
    )
    assert slack.calls == []


def test_status(env):
    seed(exp=T0 - 180)
    r = run("status")
    assert (r.exit_code, r.stdout) == (0, f"{TEAM}: user {USER}, access token expires 2026-12-12T18:23Z (expired 3m ago)\n")


# Header line


def test_read_header():
    assert read_header(f"# thrds-slack-app: {APP} {TEAM}\ndisplay_information: {{}}\n") == Header(APP, TEAM)
    assert read_header("# Notifications bot.\ndisplay_information: {}\n") is None
    with pytest.raises(ValueError) as e:
        read_header(f"# thrds-slack-app: {APP}\n")
    assert str(e.value) == f"malformed header line '# thrds-slack-app: {APP}': expected `# thrds-slack-app: APP_ID TEAM_ID`"


def test_with_header_prepends_or_replaces():
    h = Header(APP, TEAM)
    assert with_header(LOCAL, h) == f"# thrds-slack-app: {APP} {TEAM}\n{LOCAL}"
    assert with_header(f"# thrds-slack-app: A0000000009 {TEAM}\n{LOCAL}", h) == f"# thrds-slack-app: {APP} {TEAM}\n{LOCAL}"


# Diffing


def test_diff_ignores_scope_order_and_filled_in_defaults():
    assert diff(EXPORT, yaml.safe_load(LOCAL), "slack-manifest.yml") == []


def test_diff_shows_a_filled_in_key_off_its_default():
    """Dropping `pkce_enabled` etc. only while they're false: a file that turns one on, or an app that has one on
    (changed in the web UI), still diffs."""
    local = yaml.safe_load(LOCAL)
    local["oauth_config"]["pkce_enabled"] = True
    live = {**EXPORT, "settings": {**EXPORT["settings"], "is_mcp_enabled": True}}
    assert diff(live, local, "slack-manifest.yml") == [
        "--- live\n",
        "+++ slack-manifest.yml\n",
        "@@ -7,13 +7,13 @@\n",
        "     always_online: true\n",
        "     display_name: PATH Data\n",
        " oauth_config:\n",
        "+  pkce_enabled: true\n",
        "   scopes:\n",
        "     bot:\n",
        "     - channels:history\n",
        "     - chat:write\n",
        "     - chat:write.customize\n",
        " settings:\n",
        "-  is_mcp_enabled: true\n",
        "   org_deploy_enabled: false\n",
        "   socket_mode_enabled: false\n",
        "   token_rotation_enabled: false\n",
    ]


def test_diff_shows_only_the_real_change():
    local = {**EXPORT, "oauth_config": {"scopes": {"bot": ["reactions:write", "channels:history", "chat:write"]}}}
    assert diff(EXPORT, local, "slack-manifest.yml") == [
        "--- live\n",
        "+++ slack-manifest.yml\n",
        "@@ -11,7 +11,7 @@\n",
        "     bot:\n",
        "     - channels:history\n",
        "     - chat:write\n",
        "-    - chat:write.customize\n",
        "+    - reactions:write\n",
        " settings:\n",
        "   org_deploy_enabled: false\n",
        "   socket_mode_enabled: false\n",
    ]


def write_local(header: bool = True, text: str = LOCAL) -> Path:
    p = Path("slack-manifest.yml")
    p.write_text(f"# thrds-slack-app: {APP} {TEAM}\n{text}" if header else text)
    return p


def test_diff_cli_exit_codes(env, monkeypatch):
    seed()
    write_local()
    slack = fake(monkeypatch, {"apps.manifest.export": {"ok": True, "manifest": EXPORT}})
    r = run("diff")
    assert (r.exit_code, r.stdout) == (0, "")
    assert slack.calls == [Call("apps.manifest.export", "Bearer xoxe.xoxp-OLD", {"app_id": APP}, "json")]
    write_local(text=LOCAL.replace("      - chat:write.customize\n", ""))
    r = run("diff")
    assert (r.exit_code, r.stdout.splitlines()) == (1, [
        "--- live",
        "+++ slack-manifest.yml",
        "@@ -11,7 +11,6 @@",
        "     bot:",
        "     - channels:history",
        "     - chat:write",
        "-    - chat:write.customize",
        " settings:",
        "   org_deploy_enabled: false",
        "   socket_mode_enabled: false",
    ])


def test_diff_without_header_needs_an_app(env, monkeypatch):
    seed()
    write_local(header=False)
    r = run("diff")
    assert (r.exit_code, r.stderr) == (
        1, "Error: slack-manifest.yml has no `# thrds-slack-app:` line: run `slck app link APP_ID`, or pass -a/--app\n",
    )


def test_flags_override_the_header(env, monkeypatch):
    TokenStore().save({
        TEAM: TokenEntry(TEAM, USER, "xoxe.xoxp-OLD", "xoxe-1-OLD", T0 + 3600),
        "T0000000002": TokenEntry("T0000000002", USER, "xoxe.xoxp-TWO", "xoxe-1-TWO", T0 + 3600),
    })
    write_local()
    slack = fake(monkeypatch, {"apps.manifest.export": {"ok": True, "manifest": EXPORT}})
    assert run("diff").exit_code == 0
    assert run("diff", "-a", "A0000000002", "-T", "T0000000002").exit_code == 0
    assert [(c.auth, c.args) for c in slack.calls] == [
        ("Bearer xoxe.xoxp-OLD", {"app_id": APP}),
        ("Bearer xoxe.xoxp-TWO", {"app_id": "A0000000002"}),
    ]


# `validate`, `apply`


def test_validate_prints_problems(env, monkeypatch):
    seed()
    write_local()
    slack = fake(monkeypatch, {"apps.manifest.validate": {
        "ok": False,
        "error": "invalid_manifest",
        "errors": [
            {"message": "Interactivity requires a Request URL", "pointer": "/settings/interactivity"},
            {"message": "Name is too long", "pointer": "/display_information/name"},
        ],
    }})
    r = run("validate")
    assert (r.exit_code, r.stdout) == (1, "\n".join([
        "/settings/interactivity: Interactivity requires a Request URL",
        "/display_information/name: Name is too long",
    ]) + "\n")
    [call] = slack.calls
    assert (call.endpoint, call.args["app_id"], json.loads(call.args["manifest"])["display_information"]["name"]) == (
        "apps.manifest.validate", APP, "PATH Data",
    )


def apply_replies(permissions_updated: bool = False) -> dict:
    return {
        "apps.manifest.validate": {"ok": True, "errors": []},
        "apps.manifest.export": {"ok": True, "manifest": EXPORT},
        "apps.manifest.update": {"ok": True, "app_id": APP, "permissions_updated": permissions_updated},
    }


ADDED_SCOPE = LOCAL.replace("      - chat:write.customize\n", "      - chat:write.customize\n      - reactions:write\n")
ADDED_SCOPE_DIFF = [
    "--- live",
    "+++ slack-manifest.yml",
    "@@ -12,6 +12,7 @@",
    "     - channels:history",
    "     - chat:write",
    "     - chat:write.customize",
    "+    - reactions:write",
    " settings:",
    "   org_deploy_enabled: false",
    "   socket_mode_enabled: false",
]


def test_apply_dry_run_makes_no_update(env, monkeypatch):
    seed()
    write_local(text=ADDED_SCOPE)
    slack = fake(monkeypatch, apply_replies())
    r = run("apply", "-n")
    assert (r.exit_code, r.stdout.splitlines()) == (0, ADDED_SCOPE_DIFF)
    assert slack.endpoints == ["apps.manifest.validate", "apps.manifest.export"]


def test_apply_with_new_scopes_prints_next_steps(env, monkeypatch):
    seed()
    write_local(text=ADDED_SCOPE)
    slack = fake(monkeypatch, apply_replies(permissions_updated=True))
    r = run("apply", "-y")
    assert (r.exit_code, r.stdout.splitlines()) == (0, ADDED_SCOPE_DIFF + [
        f"updated app {APP}",
        "Scopes changed (bot +reactions:write): the installed tokens keep their old scopes until the app is reinstalled.",
        f"  Reinstall: https://api.slack.com/apps/{APP}/install-on-team",
        f"  Then check the deployed SLACK_BOT_TOKEN still matches the Bot User OAuth Token at https://api.slack.com/apps/{APP}/oauth",
    ])
    assert slack.endpoints == ["apps.manifest.validate", "apps.manifest.export", "apps.manifest.update"]
    update = slack.calls[-1]
    assert (update.args["app_id"], json.loads(update.args["manifest"])["oauth_config"]) == (
        APP, {"scopes": {"bot": ["channels:history", "chat:write", "chat:write.customize", "reactions:write"]}},
    )


ADDED_REDIRECT = LOCAL.replace("oauth_config:\n", "oauth_config:\n  redirect_urls:\n    - http://localhost:29382/callback\n")


def test_apply_with_only_a_new_redirect_url_prints_no_reinstall_step(env, monkeypatch):
    """Slack sets `permissions_updated` for a redirect-URL change too, but that leaves the installed tokens' scopes as they are."""
    seed()
    write_local(text=ADDED_REDIRECT)
    fake(monkeypatch, apply_replies(permissions_updated=True))
    r = run("apply", "-y")
    assert (r.exit_code, r.stdout.splitlines()) == (0, [
        "--- live",
        "+++ slack-manifest.yml",
        "@@ -7,6 +7,8 @@",
        "     always_online: true",
        "     display_name: PATH Data",
        " oauth_config:",
        "+  redirect_urls:",
        "+  - http://localhost:29382/callback",
        "   scopes:",
        "     bot:",
        "     - channels:history",
        f"updated app {APP}",
    ])


def test_scope_changes_lists_each_added_and_dropped_scope_by_kind():
    live = {"oauth_config": {"scopes": {"bot": ["chat:write", "channels:history"], "user": ["search:read"]}}}
    local = {"oauth_config": {"redirect_urls": ["http://localhost:29382/callback"], "scopes": {"bot": ["reactions:write", "chat:write"]}}}
    assert scope_changes(live, local) == ["bot +reactions:write", "bot -channels:history", "user -search:read"]
    assert scope_changes(live, {**live, "oauth_config": {**live["oauth_config"], "redirect_urls": ["http://x/cb"]}}) == []


def test_apply_without_changes_does_nothing(env, monkeypatch):
    seed()
    write_local()
    slack = fake(monkeypatch, apply_replies())
    r = run("apply")
    assert (r.exit_code, r.stdout, r.stderr) == (0, "", f"slack-manifest.yml: app {APP} already matches\n")
    assert slack.endpoints == ["apps.manifest.validate", "apps.manifest.export"]


def test_apply_declined_makes_no_update(env, monkeypatch):
    seed()
    write_local(text=ADDED_SCOPE)
    slack = fake(monkeypatch, apply_replies())
    r = run("apply", input="n\n")
    assert (r.exit_code, r.stderr) == (1, f"Update app {APP} in {TEAM}? [y/N]: n\nAborted!\n")
    assert slack.endpoints == ["apps.manifest.validate", "apps.manifest.export"]


# `create`, `link`, `export`


CREATED = {
    "ok": True,
    "app_id": APP,
    "credentials": {
        "client_id": "1.2",
        "client_secret": "CLIENT-SECRET",
        "verification_token": "VERIFICATION-TOKEN",
        "signing_secret": "SIGNING-SECRET",
    },
    "oauth_authorize_url": "https://slack.com/oauth/v2/authorize?client_id=1.2&scope=chat:write",
}


# `LOCAL` with user scopes too, as a thrds app has: installing it makes a user token as well as the bot's.
LOCAL_USER = LOCAL.replace("    bot:\n", "    user:\n      - chat:write\n    bot:\n")


def test_create_refuses_a_linked_file(env, monkeypatch):
    seed()
    write_local()
    slack = fake(monkeypatch, {})
    r = run("create")
    assert (r.exit_code, r.stderr) == (1, f"Error: slack-manifest.yml already belongs to app {APP}: `slck app apply` updates it\n")
    assert slack.calls == []


def test_link_checks_the_app_then_writes_the_header(env, monkeypatch):
    seed()
    path = write_local(header=False)
    slack = fake(monkeypatch, {"apps.manifest.export": {"ok": True, "manifest": EXPORT}})
    r = run("link", APP)
    assert (r.exit_code, r.stdout) == (0, f"slack-manifest.yml: linked to PATH Data ({APP}) in {TEAM}\n")
    assert path.read_text() == f"# thrds-slack-app: {APP} {TEAM}\n{LOCAL}"
    assert slack.endpoints == ["apps.manifest.export"]


def test_link_to_an_unreadable_app_writes_nothing(env, monkeypatch):
    seed()
    path = write_local(header=False)
    fake(monkeypatch, {"apps.manifest.export": {"ok": False, "error": "app_not_found"}})
    r = run("link", APP)
    assert (r.exit_code, r.stderr) == (1, "Error: Slack API error: app_not_found\n")
    assert path.read_text() == LOCAL


def test_export_prints_the_header_then_slack_order(env, monkeypatch):
    seed()
    fake(monkeypatch, {"apps.manifest.export": {"ok": True, "manifest": EXPORT}})
    r = run("export", APP)
    assert (r.exit_code, r.stdout.splitlines()[:6]) == (0, [
        f"# thrds-slack-app: {APP} {TEAM}",
        "display_information:",
        "  name: PATH Data",
        "  description: PATH ridership data updates from pa.hccs.dev",
        "  background_color: '#1a1a2e'",
        "features:",
    ])


# `delete`


def test_delete_names_the_app_then_deletes_it(env, monkeypatch):
    seed()
    slack = fake(monkeypatch, {"apps.manifest.export": {"ok": True, "manifest": EXPORT}, "apps.manifest.delete": {"ok": True}})
    r = run("delete", APP, input="y\n")
    assert (r.exit_code, r.stdout, r.stderr) == (
        0,
        f"deleted app {APP} (PATH Data) from {TEAM}\n",
        f"Delete app {APP} (PATH Data) from {TEAM}? Its tokens stop working; there's no undo. [y/N]: y\n",
    )
    assert [(c.endpoint, c.args, c.encoding) for c in slack.calls] == [("apps.manifest.export", {"app_id": APP}, "json"), ("apps.manifest.delete", {"app_id": APP}, "json")]


def test_delete_declined_deletes_nothing(env, monkeypatch):
    seed()
    slack = fake(monkeypatch, {"apps.manifest.export": {"ok": True, "manifest": EXPORT}})
    r = run("delete", APP, input="n\n")
    assert (r.exit_code, r.stderr) == (1, f"Delete app {APP} (PATH Data) from {TEAM}? Its tokens stop working; there's no undo. [y/N]: n\nAborted!\n")
    assert slack.endpoints == ["apps.manifest.export"]


def test_delete_an_unreadable_app_asks_nothing(env, monkeypatch):
    seed()
    slack = fake(monkeypatch, {"apps.manifest.export": {"ok": False, "error": "app_not_found"}})
    r = run("delete", "-y", APP)
    assert (r.exit_code, r.stderr) == (1, "Error: Slack API error: app_not_found\n")
    assert slack.endpoints == ["apps.manifest.export"]
