from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from jarvis.agent import Jarvis, _sanitize_content
from jarvis.config import Settings
from jarvis.db import Database
from jarvis.server import create_app
from jarvis.tools import ToolExecutor


# ---- a fake Claude client that replays scripted responses ----------------------

class FakeMessage:
    def __init__(self, content, stop_reason):
        self.content = content
        self.stop_reason = stop_reason

    def to_dict(self):
        return {"content": self.content, "stop_reason": self.stop_reason}


class FakeStream:
    def __init__(self, message):
        self.message = message

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def __iter__(self):
        for block in self.message.content:
            yield SimpleNamespace(type="content_block_start", content_block=SimpleNamespace(**block))
            if block["type"] == "text":
                yield SimpleNamespace(type="text", text=block["text"])

    def get_final_message(self):
        return self.message


class FakeClient:
    def __init__(self, scripted):
        self.scripted = list(scripted)
        self.requests = []
        self.beta = SimpleNamespace(messages=SimpleNamespace(stream=self._stream))

    def _stream(self, **kwargs):
        self.requests.append(json.loads(json.dumps(kwargs)))
        return FakeStream(self.scripted.pop(0))


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    s = Settings.from_env()
    return replace(s, db_path=tmp_path / "j.db", user_name="Sharad", password="", username="")


def make(settings, scripted):
    client = FakeClient(scripted)
    return Jarvis(Database(settings.db_path), settings, client=client), client


# ---- tests -------------------------------------------------------------------

def test_plain_reply_is_saved_and_titled(settings):
    jarvis, client = make(settings, [FakeMessage([{"type": "text", "text": "Hello Sharad!"}], "end_turn")])
    cid = jarvis.new_conversation("career")
    events = list(jarvis.chat(cid, "Hi Jarvis, help me prep for a promotion talk"))
    assert "".join(e["text"] for e in events if e["type"] == "text") == "Hello Sharad!"
    assert events[-1]["type"] == "done"

    req = client.requests[0]
    assert req["model"] == settings.model
    assert req["thinking"]["type"] == "adaptive"
    assert req["fallbacks"] == "default"
    assert "Career coach mode" in req["system"][0]["text"]
    assert req["messages"][0]["content"][1]["text"].startswith("Hi Jarvis")

    shown = jarvis.db.display_messages(cid)
    assert [m["role"] for m in shown] == ["user", "assistant"]
    assert jarvis.db.get_conversation(cid)["title"].startswith("Hi Jarvis")


def test_tool_loop_saves_memory_and_history_is_append_only(settings):
    tool_turn = FakeMessage(
        [
            {"type": "thinking", "thinking": "", "signature": "sig"},
            {"type": "tool_use", "id": "tu_1", "name": "remember",
             "input": {"category": "career", "content": "Aims to become an engineering manager by 2027", "importance": 5}},
        ],
        "tool_use",
    )
    final = FakeMessage([{"type": "text", "text": "Noted that."}], "end_turn")
    second = FakeMessage([{"type": "text", "text": "Sure."}], "end_turn")
    jarvis, client = make(settings, [tool_turn, final, second])
    cid = jarvis.new_conversation()

    events = list(jarvis.chat(cid, "I want to be an EM by 2027"))
    assert any(e["type"] == "activity" and e["text"] == "Saved to memory" for e in events)
    assert jarvis.db.list_memories()[0]["content"].startswith("Aims to become")

    # Second request carries the tool result; the first request is its exact prefix.
    r1, r2 = client.requests[0]["messages"], client.requests[1]["messages"]
    assert r2[: len(r1)] == r1
    assert r2[-1]["content"][0]["type"] == "tool_result"

    list(jarvis.chat(cid, "thanks"))
    r3 = client.requests[2]["messages"]
    assert r3[: len(r2)] == r2  # history is never edited
    assert client.requests[2]["system"] == client.requests[0]["system"]  # system prompt frozen


def test_mode_switch_is_appended_as_system_message(settings):
    jarvis, client = make(settings, [FakeMessage([{"type": "text", "text": "ok"}], "end_turn")] * 2)
    cid = jarvis.new_conversation("jarvis")
    list(jarvis.chat(cid, "hello"))
    list(jarvis.chat(cid, "let's talk money", mode="finance"))
    msgs = client.requests[1]["messages"]
    assert msgs[-2]["role"] == "user" and msgs[-1]["role"] == "system"
    assert "Money coach mode" in msgs[-1]["content"]
    assert jarvis.db.get_conversation(cid)["mode"] == "finance"


def test_refusal_is_not_saved(settings):
    jarvis, _ = make(settings, [FakeMessage([], "refusal")])
    cid = jarvis.new_conversation()
    events = list(jarvis.chat(cid, "something"))
    assert events[-1]["type"] == "error"
    assert jarvis.db.api_messages(cid) == []


def test_tool_validation_and_sensitive_data(settings):
    ex = ToolExecutor(Database(settings.db_path), settings)
    text, err = ex.run("remember", {"category": "finance"})
    assert err and "content" in text
    text, err = ex.run("remember", {"category": "finance", "content": "Card 4111 1111 1111 1111"})
    assert err
    text, err = ex.run("log_transaction", {"kind": "expense", "amount": 450, "category": "Groceries"})
    assert not err
    summary = json.loads(ex.run("finance_summary", {})[0])
    assert summary["totals_by_currency"]["INR"]["expense"] == 450
    text, err = ex.run("add_goal", {"title": "Emergency fund", "area": "finance", "target_date": "2027-02-30"})
    assert err and "real date" in text


def test_sanitize_after_mid_output_fallback():
    content = [
        {"type": "thinking", "thinking": "", "signature": "a"},
        {"type": "text", "text": "partial"},
        {"type": "fallback", "from": {"model": "x"}, "to": {"model": "y"}},
        {"type": "thinking", "thinking": "", "signature": "b"},
        {"type": "text", "text": "rest"},
    ]
    out = _sanitize_content(content)
    assert [b["type"] for b in out] == ["text", "fallback", "thinking", "text"]


def test_web_api_end_to_end(settings):
    jarvis, _ = make(settings, [FakeMessage([{"type": "text", "text": "Hi!"}], "end_turn")])
    client = TestClient(create_app(settings, jarvis))
    assert client.get("/").status_code == 200
    conv = client.post("/api/conversations", json={"mode": "learning"}).json()
    assert conv["mode"] == "learning" and conv["system_prompt"] is None
    with client.stream("POST", f"/api/conversations/{conv['id']}/chat", json={"message": "teach me SQL"}) as r:
        body = "".join(r.iter_text())
    assert '"type": "done"' in body
    detail = client.get(f"/api/conversations/{conv['id']}").json()
    assert [m["display_text"] for m in detail["messages"]] == ["teach me SQL", "Hi!"]


def test_password_protects_the_app(settings):
    s = replace(settings, password="secret")
    jarvis, _ = make(s, [])
    client = TestClient(create_app(s, jarvis))
    assert client.get("/api/config").status_code == 401
    assert client.get("/api/config", auth=("me", "secret")).status_code == 200


def test_cookie_login_flow(settings):
    s = replace(settings, password="secret")
    jarvis, _ = make(s, [])
    client = TestClient(create_app(s, jarvis))
    r = client.get("/", follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "/login"
    assert client.post("/api/login", json={"password": "nope"}).status_code == 401
    assert client.post("/api/login", json={"password": "secret"}).status_code == 200
    assert client.get("/api/config").json()["auth"] is True  # cookie now set
    assert client.get("/").status_code == 200
    client.post("/api/logout")
    assert client.get("/api/config").status_code == 401


def test_terminal_shares_history_with_server(settings):
    """The terminal client talks to the same server the phone uses, so both see one history."""
    import socket
    import threading
    import time

    import uvicorn

    from jarvis.remote import RemoteJarvis

    s = replace(settings, password="secret")
    jarvis, _ = make(s, [FakeMessage([{"type": "text", "text": "From the server"}], "end_turn")])
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(create_app(s, jarvis), host="127.0.0.1", port=port, log_level="error"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.05)
    try:
        remote = RemoteJarvis(f"http://127.0.0.1:{port}", "secret")
        cid = remote.new_conversation("business")
        events = list(remote.chat(cid, "pricing my consulting offer"))
        assert "".join(e.get("text", "") for e in events if e["type"] == "text") == "From the server"
        # A browser on another device sees the same conversation.
        assert [m["display_text"] for m in jarvis.db.display_messages(cid)] == [
            "pricing my consulting offer", "From the server"]
        assert remote.list_conversations()[0]["id"] == cid
        bad = list(RemoteJarvis(f"http://127.0.0.1:{port}", "wrong").chat(cid, "hi"))
        assert bad[0]["type"] == "error" and "401" in bad[0]["text"]
    finally:
        server.should_exit = True
        thread.join(5)


def test_voice_messages_tell_claude_the_spoken_language(settings):
    jarvis, client = make(settings, [FakeMessage([{"type": "text", "text": "नमस्ते!"}], "end_turn")])
    cid = jarvis.new_conversation()
    list(jarvis.chat(cid, "नमस्ते जार्विस", voice_lang="hi-IN"))
    context = client.requests[0]["messages"][0]["content"][0]["text"]
    assert "Spoken by voice (Hindi)" in context
    assert "Devanagari" in client.requests[0]["system"][0]["text"]


def test_speech_endpoints(settings, monkeypatch):
    jarvis, _ = make(settings, [])
    client = TestClient(create_app(settings, jarvis))
    assert client.get("/api/speech").json() == {"azure": False}
    assert client.post("/api/speech/token").status_code == 404

    s = replace(settings, azure_speech_key="SECRETKEY123", azure_speech_region="centralindia")
    calls = []

    class FakeRes:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def read(self): return b"tok123"

    def fake_urlopen(req, timeout=0):
        calls.append((req.full_url, req.headers))
        return FakeRes()

    monkeypatch.setattr("jarvis.server.urllib.request.urlopen", fake_urlopen)
    client = TestClient(create_app(s, make(s, [])[0]))
    cfg = client.get("/api/speech").json()
    assert cfg["azure"] and cfg["voices"]["hi"] == "hi-IN-SwaraNeural"
    assert client.post("/api/speech/token").json()["token"] == "tok123"
    client.post("/api/speech/token")
    assert len(calls) == 1  # cached
    assert "centralindia.api.cognitive.microsoft.com" in calls[0][0]
    assert "SECRETKEY123" not in client.get("/api/speech").text  # key never reaches the browser


def test_static_module_types(settings):
    jarvis, _ = make(settings, [])
    client = TestClient(create_app(settings, jarvis))
    for path, ctype in [("/static/avatar.mjs", "javascript"), ("/static/vendor/three/build/three.module.js", "javascript"),
                        ("/static/avatar/jarvis.glb", "model/gltf-binary")]:
        r = client.get(path)
        assert r.status_code == 200 and ctype in r.headers["content-type"], (path, r.headers.get("content-type"))


def test_updates_reach_every_device(settings):
    jarvis, _ = make(settings, [])
    client = TestClient(create_app(settings, jarvis))
    v = client.get("/api/version")
    assert v.status_code == 200 and len(v.json()["version"]) == 12 and v.headers["cache-control"] == "no-store"
    assert client.get("/static/app.js").headers["cache-control"] == "no-cache"
    assert client.get("/sw.js").headers["cache-control"] == "no-cache"
    assert "max-age" in client.get("/static/avatar/jarvis.glb").headers["cache-control"]
