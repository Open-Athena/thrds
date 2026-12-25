"""Regression tests for transport-layer robustness (specs/transport-robustness.md)."""
from __future__ import annotations

import json
import re
from urllib.error import URLError

import pytest

from tests.http_fakes import Resp, answer
from thrds import LinkedThread, Section
from thrds._http import fetch_bytes
from thrds.core import EditRateLimited, Image
from thrds.discord import DiscordApiError, DiscordClient, DiscordWebhookClient
from thrds.slack import SlackApiError, SlackClient, api_request


class _FakeSlackClient(SlackClient):
    """SlackClient with `_request` stubbed to a scripted dispatcher.

    Handlers are per-endpoint callables receiving (data, method) and returning a
    response dict (mirroring the real Slack API shape). Missing handlers raise.
    """
    def __init__(self, handlers):
        super().__init__(token="x", channel="C")
        self._handlers = handlers
        self.calls: list[tuple[str, dict | None, str]] = []

    def _request(self, endpoint, data=None, method="POST"):
        self.calls.append((endpoint, data, method))
        handler = self._handlers.get(endpoint)
        if handler is None:
            raise NotImplementedError(f"no handler for {endpoint}")
        return handler(data, method)


def test_slack_sync_linked_common_digest_shape_fewer_messages():
    """21-section digest: phase-1 packs 2 msgs, phase-4 real URLs would pack 1.

    Partition preservation keeps the phase-1 count in phase 4, so the 2 edits
    both succeed and every rebuilt message stays ≤ SLACK_MESSAGE_LIMIT.
    """
    from thrds.slack import SLACK_MESSAGE_LIMIT
    real_url_template = (
        "https://openathena.slack.com/archives/C0AQC2VKEJF/"
        "p1234567890{i:06d}?thread_ts=1234567890.123456&cid=C0AQC2VKEJF"
    )
    ts_counter = iter(f"1.{i:06d}" for i in range(1000))
    posts: list[str] = []
    edits: list[tuple[str, str]] = []

    def on_auth(_data, _method):
        return {"ok": True, "user_id": "U1", "bot_id": "B1"}

    def on_post(data, _method):
        ts = next(ts_counter)
        posts.append(data["text"])
        return {"ok": True, "ts": ts}

    def on_edit(data, _method):
        edits.append((data["ts"], data["text"]))
        return {"ok": True}

    def on_replies(_data, _method):
        return {"ok": True, "messages": []}

    permalink_counter = iter(range(1000))
    def on_permalink(_data, _method):
        return {"ok": True, "permalink": real_url_template.format(i=next(permalink_counter))}

    client = _FakeSlackClient({
        "auth.test": on_auth,
        "chat.postMessage": on_post,
        "chat.update": on_edit,
        "conversations.replies": on_replies,
        "chat.getPermalink": on_permalink,
    })

    linked = LinkedThread(
        summary_prefix="*Weekly summary*",
        sections=[Section(title=f"Topic {i:02d}", summary="w" * 40, body="b") for i in range(21)],
    )
    result = client.sync_linked(linked, pace=0.0, jitter=0.0)
    assert len(result.summary_ids) == 2
    assert len(edits) == 2
    assert [len(c) <= SLACK_MESSAGE_LIMIT for _, c in edits] == [True, True]
    url_pattern = re.compile(r"<(https://[^|]+)\|")
    found_urls = [url for _, content in edits for url in url_pattern.findall(content)]
    assert found_urls == [real_url_template.format(i=i) for i in range(21)]


def test_slack_sync_linked_raises_on_undersized_placeholder():
    """Real permalink longer than the placeholder upper bound → the phase-4
    render produces an over-limit message; the length check raises with an
    actionable RuntimeError instead of the message reaching Slack."""
    ts_counter = iter(f"1.{i:06d}" for i in range(1000))

    def on_auth(_data, _method):
        return {"ok": True, "user_id": "U1", "bot_id": "B1"}

    def on_post(data, _method):
        return {"ok": True, "ts": next(ts_counter)}

    def on_edit(_data, _method):
        return {"ok": True}

    def on_replies(_data, _method):
        return {"ok": True, "messages": []}

    # Real permalink pathologically longer than the 180-char placeholder — the
    # only regime where partition preservation cannot bound the phase-4 size.
    def on_permalink(_data, _method):
        return {"ok": True, "permalink": "https://s.slack.com/x" + "z" * 400}

    client = _FakeSlackClient({
        "auth.test": on_auth,
        "chat.postMessage": on_post,
        "chat.update": on_edit,
        "conversations.replies": on_replies,
        "chat.getPermalink": on_permalink,
    })

    linked = LinkedThread(
        summary_prefix="",
        sections=[
            Section(title=f"S{i}", summary="x" * 300, body=f"Detail {i}")
            for i in range(8)
        ],
    )
    with pytest.raises(RuntimeError, match=r"phase-4 message \d+ rendered to \d+ chars.*bump the placeholder"):
        client.sync_linked(linked, pace=0.0, jitter=0.0)


def test_slack_post_and_edit_raise_on_a_line_over_the_section_limit():
    """A body over `SLACK_MESSAGE_LIMIT` goes out as sections (`tests/test_image_blocks.py`); a line no section can hold raises."""
    from thrds.slack import SLACK_MESSAGE_LIMIT
    client = _FakeSlackClient({})
    for send in (lambda c: client.post(c), lambda c: client.edit("1.000001", c)):
        with pytest.raises(ValueError, match=r"^Message body has a line over Slack's 3000-char section limit \(4001 chars\)$"):
            send("x" * (SLACK_MESSAGE_LIMIT + 1))


@pytest.fixture
def slept(monkeypatch) -> list[float]:
    """Backoff sleeps, recorded instead of slept (both clients look `time.sleep` up per call)."""
    out: list[float] = []
    monkeypatch.setattr("time.sleep", lambda t: out.append(t))
    return out


class Net:
    """`urlopen` answering with ``replies`` in order (see `tests.http_fakes.answer`), recording ``calls``."""
    def __init__(self):
        self.replies: list = []
        self.calls: list = []

    def __call__(self, req, *a, **k):
        self.calls.append(req)
        return answer(req, self.replies.pop(0))


@pytest.fixture
def net(monkeypatch) -> Net:
    n = Net()
    monkeypatch.setattr("thrds._http.urllib.request.urlopen", n)
    return n


def _discord() -> DiscordClient:
    return DiscordClient(token="x", channel_id="c", guild_id="g")


@pytest.fixture
def nonce(monkeypatch) -> str:
    monkeypatch.setattr("thrds.discord.uuid.uuid4", lambda: type("U", (), {"hex": "n" * 32})())
    return "n" * 25


BAD_GATEWAY = (502, "<html>Bad Gateway</html>")


def test_discord_post_carries_a_nonce_so_a_5xx_is_retried(net, slept, nonce):
    """A bot's message create is sent with an enforced nonce: a retry after a 5xx or a timeout gets
    the first try's message back, never a second one."""
    net.replies = [BAD_GATEWAY, URLError(TimeoutError("timed out")), (200, '{"id": "abc"}')]
    assert _discord().post("hi").id == "abc"
    body = {"content": "hi", "nonce": nonce, "enforce_nonce": True}
    assert [(r.get_method(), r.full_url, json.loads(r.data), r.get_header("User-agent"), r.get_header("Authorization")) for r in net.calls] == [
        ("POST", "https://discord.com/api/v10/channels/c/messages", body, DiscordClient._USER_AGENT, "Bot x"),
    ] * 3
    assert DiscordClient._USER_AGENT.startswith("DiscordBot (https://github.com/Open-Athena/thrds, ")
    assert len(slept) == 2


def test_discord_retries_a_non_json_2xx(net, slept, nonce):
    """A Cloudflare interstitial (200 with HTML) is retried."""
    net.replies = [(200, "<html>error code: 1015</html>"), (200, '{"id": "abc"}')]
    assert _discord().post("hi").id == "abc"
    assert len(net.calls) == 2


def test_discord_429_waits_its_retry_after(net, slept, nonce):
    net.replies = [(429, '{"message": "rate limited", "retry_after": 0.25, "code": 20028}'), (200, '{"id": "abc"}')]
    assert _discord().post("hi").id == "abc"
    assert slept == [0.25]


def test_discord_edit_rate_limit_raises_without_a_retry(net, slept):
    net.replies = [(429, '{"code": 30046, "message": "You have reached the maximum edits."}')]
    with pytest.raises(EditRateLimited) as e:
        _discord().edit("1", "hi")
    assert (str(e.value), len(net.calls), slept) == ("You have reached the maximum edits.", 1, [])


@pytest.mark.parametrize("replies, error, code, definite", [
    ([BAD_GATEWAY] * 4, "Discord PATCH /channels/c/messages/1: HTTP 502: <html>Bad Gateway</html> (after 4 attempts)", None, False),
    ([URLError("Couldn't resolve host")] * 4, "Discord PATCH /channels/c/messages/1: Couldn't resolve host (after 4 attempts)", "transport_error", False),
    ([(200, "")] * 4, "Discord PATCH /channels/c/messages/1: HTTP 200, empty body (expected entity) (after 4 attempts)", "invalid_response", False),
    ([(403, '{"message": "Missing Access", "code": 50001}')], "Discord API error: Missing Access (code 50001)", 50001, True),
    ([(404, "not here")], "Discord PATCH /channels/c/messages/1: HTTP 404: not here", None, True),
])
def test_discord_failures(net, slept, replies, error, code, definite):
    net.replies = list(replies)
    with pytest.raises(DiscordApiError) as e:
        _discord().edit("1", "hi")
    assert (str(e.value), e.value.code, e.value.definite, len(net.calls)) == (error, code, definite, len(replies))


@pytest.mark.parametrize("reply, code", [(BAD_GATEWAY, None), (URLError(TimeoutError("timed out")), "timeout")])
def test_posts_without_a_nonce_are_not_sent_twice(net, slept, reply, code):
    """A webhook post or a thread create has no nonce: after a 5xx or a timeout it may have landed, so
    it raises (not `definite`) rather than risk a duplicate, as Slack's `chat.postMessage` does."""
    for send in (
        lambda: DiscordWebhookClient("https://discord.com/api/webhooks/1/secret").post("hi"),
        lambda: _discord().create_thread("1", "digest"),
    ):
        net.replies, net.calls[:] = [reply], []
        with pytest.raises(DiscordApiError) as e:
            send()
        assert (e.value.code, e.value.definite, len(net.calls), slept) == (code, False, 1, [])


def test_discord_204_is_none(net, slept):
    net.replies = [(204, "")]
    assert _discord()._call("DELETE", "/channels/c/messages/1") is None
    assert len(net.calls) == 1


def test_discord_multipart(net, slept, tmp_path, monkeypatch):
    monkeypatch.setattr("thrds._http.uuid.uuid4", lambda: type("U", (), {"hex": "B"})())
    png = tmp_path / "chart.png"
    png.write_bytes(b"\x89PNG")
    net.replies = [(200, '{"id": "m1"}')]
    hook = DiscordWebhookClient("https://discord.com/api/webhooks/1/secret")
    assert hook.post("here", images=[Image(path=str(png))]).id == "m1"
    (req,) = net.calls
    assert (req.full_url, req.get_header("Content-type")) == (
        "https://discord.com/api/webhooks/1/secret?wait=true", "multipart/form-data; boundary=thrds-B",
    )
    assert req.data.split(b"\r\n") == [
        b"--thrds-B",
        b'Content-Disposition: form-data; name="payload_json"',
        b"",
        b'{"content": "here", "attachments": [{"id": 0, "filename": "chart.png"}]}',
        b"--thrds-B",
        b'Content-Disposition: form-data; name="files[0]"; filename="chart.png"',
        b"Content-Type: image/png",
        b"",
        b"\x89PNG",
        b"--thrds-B--",
        b"",
    ]


def _slack() -> SlackClient:
    return SlackClient(token="xoxb-x", channel="C1")


OK = (200, '{"ok": true, "ts": "1.0"}')


def test_slack_retries_429_after_its_retry_after(net, slept):
    net.replies = [Resp(b'{"ok": false, "error": "ratelimited"}', 429, {"Retry-After": "30"}), OK]
    assert _slack()._request("chat.postMessage", {"channel": "C1", "text": "hi"})["ts"] == "1.0"
    assert (slept, net.calls[0].get_header("User-agent")) == ([30.0], "thrds (https://github.com/Open-Athena/thrds)")


def test_slack_retries_5xx_and_transport_errors_only_where_sending_twice_is_safe(net, slept):
    net.replies = [BAD_GATEWAY, URLError(TimeoutError("timed out")), OK]
    assert _slack()._request("chat.update", {"channel": "C1", "ts": "1.0", "text": "hi"})["ok"] is True
    assert len(net.calls) == 3
    # A post that may have landed isn't sent again: the error says so (`definite` is False).
    for reply, code in [(BAD_GATEWAY, "http_502"), (URLError(TimeoutError("timed out")), "timeout"), (URLError("refused"), "transport_error"), ((200, "<html>proxy</html>"), "invalid_response")]:
        net.replies, net.calls[:] = [reply], []
        with pytest.raises(SlackApiError) as e:
            _slack()._request("chat.postMessage", {"channel": "C1", "text": "hi"})
        assert (e.value.code, e.value.definite, len(net.calls)) == (code, False, 1)
    net.replies, net.calls[:] = [BAD_GATEWAY] * 4, []
    with pytest.raises(SlackApiError) as e:
        _slack()._request("conversations.history", {"channel": "C1"})
    assert (e.value.code, str(e.value), len(net.calls)) == (
        "http_502", "Slack API error: http_502: HTTP 502: <html>Bad Gateway</html> (after 4 attempts)", 4,
    )


def test_slack_sends_each_method_as_its_reference_documents_it(net, slept):
    """A method Slack documents as GET sends its arguments as a query string; a POST sends JSON only where the method
    lists `application/json` (Slack ignores a JSON body elsewhere), else form-encoded, as for a method the reference
    doesn't list. ``method`` / ``form`` override that."""
    calls = [
        ("conversations.info", {"channel": "C1"}, {}),
        ("chat.getPermalink", {"channel": "C1", "message_ts": "1.0"}, {}),
        ("auth.test", None, {}),
        ("chat.postMessage", {"channel": "C1", "text": "hi"}, {}),
        ("files.getUploadURLExternal", {"filename": "a.png", "length": 3}, {}),
        ("undocumented.method", {"x": 1}, {}),
        ("conversations.info", {"channel": "C1"}, {"method": "POST"}),
        ("chat.postMessage", {"channel": "C1"}, {"form": True}),
        ("files.getUploadURLExternal", {"filename": "a.png"}, {"form": False}),
    ]
    net.replies = [OK] * len(calls)
    for endpoint, data, kw in calls:
        api_request(endpoint, "xoxb-t", data, **kw)
    assert [
        f"{r.get_method()} {r.full_url.removeprefix('https://slack.com/api/')} {r.get_header('Content-type', '-')} {(r.data or b'').decode()}"
        for r in net.calls
    ] == [
        "GET conversations.info?channel=C1 - ",
        "GET chat.getPermalink?channel=C1&message_ts=1.0 - ",
        "POST auth.test application/json; charset=utf-8 ",
        'POST chat.postMessage application/json; charset=utf-8 {"channel": "C1", "text": "hi"}',
        "POST files.getUploadURLExternal application/x-www-form-urlencoded filename=a.png&length=3",
        "POST undocumented.method application/x-www-form-urlencoded x=1",
        "POST conversations.info application/x-www-form-urlencoded channel=C1",
        "POST chat.postMessage application/x-www-form-urlencoded channel=C1",
        'POST files.getUploadURLExternal application/json; charset=utf-8 {"filename": "a.png"}',
    ]

def test_slack_4xx_is_definite(net, slept):
    net.replies = [(403, "forbidden")]
    with pytest.raises(SlackApiError) as e:
        _slack()._request("chat.update", {"channel": "C1", "ts": "1.0", "text": "hi"})
    assert (e.value.code, e.value.definite, str(e.value)) == ("http_403", True, "Slack API error: 403 forbidden (chat.update: text 2 chars / 2 stored bytes)")


def test_fetch_bytes(net, slept):
    net.replies = [BAD_GATEWAY, (200, b"PNG")]
    assert fetch_bytes("https://e.dev/a.png") == b"PNG"
    net.replies, net.calls[:] = [(404, "gone")], []
    with pytest.raises(RuntimeError) as e:
        fetch_bytes("https://e.dev/b.png", label="GET emoji b.png")
    assert str(e.value) == "GET emoji b.png: HTTP 404: gone"
