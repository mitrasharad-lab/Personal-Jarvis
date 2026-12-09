from __future__ import annotations

import io
import json
import re
import threading
import zipfile
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from jarvis.agent import Jarvis
from jarvis.config import Settings
from jarvis.db import Database
from jarvis.importer import SOURCE, Importer, load_export, note_files, search_notes
from jarvis.prompts import build_system_prompt
from jarvis.server import create_app
from jarvis.tools import ToolExecutor


def _export_zip() -> bytes:
    convs = [
        {
            "uuid": "aaa", "name": "Salary negotiation", "created_at": "2026-01-05T10:00:00Z",
            "chat_messages": [
                {"sender": "human", "created_at": "2026-01-05T10:00:00Z",
                 "content": [{"type": "text", "text": "I'm a product manager in Bengaluru, offered 40 LPA. Counter?"}]},
                {"sender": "assistant", "created_at": "2026-01-05T10:01:00Z", "text": "Counter at 46 LPA. " * 200},
            ],
        },
        {
            "uuid": "bbb", "name": "SIP plan", "created_at": "2026-03-01T09:00:00Z",
            "chat_messages": [
                {"sender": "human", "text": "Help me plan a 25k monthly SIP",
                 "attachments": [{"file_name": "budget.csv", "extracted_content": "rent,30000"}]},
                {"sender": "assistant", "text": "Split it across index funds."},
            ],
        },
        {"uuid": "ccc", "name": "empty", "chat_messages": []},
    ]
    projects = [{"uuid": "p1", "name": "Jarvis", "description": "My assistant project", "docs": []}]
    memories = [{"conversations_memory": "Sharad is a product manager who prefers direct, practical advice.", "account_uuid": "x"}]
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("data-2026/conversations.json", json.dumps(convs))
        z.writestr("data-2026/projects.json", json.dumps(projects))
        z.writestr("data-2026/memories.json", json.dumps(memories))
        z.writestr("data-2026/users.json", "[]")
    return buf.getvalue()


class FakeImportClient:
    """Answers map, topic and profile prompts the way Claude would, and records them."""

    def __init__(self):
        self.calls = []
        self.beta = SimpleNamespace(messages=SimpleNamespace(stream=self._stream))

    def _stream(self, **kw):
        prompt = kw["messages"][0]["content"]
        self.calls.append(kw)
        fmt = kw["output_config"].get("format")
        if fmt and "conversations" in fmt["schema"]["properties"]:
            ids = re.findall(r'<conversation id="([^"]+)"', prompt)
            out = {
                "conversations": [{"id": i, "topic": "finance" if i == "c:bbb" else "career",
                                   "summary": f"summary of {i}", "details": ["a detail"]} for i in ids],
                "facts": [
                    {"category": "career", "content": "Sharad is a product manager in Bengaluru.", "importance": 5, "as_of": "2026-01-05"},
                    {"category": "finance", "content": "Sharad's card number is 4111 1111 1111 1111.", "importance": 1, "as_of": ""},
                ],
                "goals": [{"title": "Invest 25k a month", "area": "finance", "why": "wealth", "status": "active", "as_of": "2026-03-01"}],
            }
            text = json.dumps(out)
        elif fmt:
            text = json.dumps({
                "profile_markdown": "# About Sharad\n\nProduct manager in Bengaluru.",
                "memories": [
                    {"category": "career", "content": "Sharad is a product manager in Bengaluru.", "importance": 5},
                    {"category": "preference", "content": "Sharad prefers direct, practical advice.", "importance": 4},
                ],
                "goals": [{"title": "Invest 25k a month", "area": "finance", "why": "wealth", "next_step": "Start the SIP"}],
            })
        else:
            topic = re.search(r"This chapter is: (.+?)\.", prompt).group(1)
            text = f"# {topic}\n\n## In short\nNotes about the SIP and salary."
        msg = SimpleNamespace(stop_reason="end_turn", content=[SimpleNamespace(type="text", text=text)])
        return _Ctx(msg)


class _Ctx:
    def __init__(self, msg):
        self.msg = msg

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def get_final_message(self):
        return self.msg


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    s = Settings.from_env()
    return replace(s, db_path=tmp_path / "j.db", user_name="Sharad", password="", username="")


def test_load_export_reads_zip_projects_and_memory():
    export = load_export(_export_zip(), "Sharad")
    ids = [i.id for i in export.items]
    assert "c:ccc" not in ids  # no text, skipped
    assert ids[0] == "m:claude-memory"
    assert {"c:aaa", "c:bbb", "p:p1"} <= set(ids)
    sal = next(i for i in export.items if i.id == "c:aaa")
    assert "Sharad: I'm a product manager" in sal.text
    assert "[…]" in sal.text  # long assistant reply trimmed
    sip = next(i for i in export.items if i.id == "c:bbb")
    assert "[attached budget.csv]" in sip.text
    est = export.estimate()
    assert est["conversations"] == 2 and est["first_date"] == "2026-01-05" and est["est_cost_usd"] > 0


def test_load_export_rejects_bad_input():
    with pytest.raises(ValueError):
        load_export(b"not json")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("other.txt", "x")
    with pytest.raises(ValueError):
        load_export(buf.getvalue())


def test_import_writes_notes_and_memory_and_is_repeatable(settings):
    db = Database(settings.db_path)
    db.add_memory("other", "Saved by Jarvis in chat", 3)
    client = FakeImportClient()
    stats = Importer(db, settings, client).run(load_export(_export_zip(), "Sharad"))

    out = settings.import_dir
    assert set(note_files(out)) >= {"README.md", "profile.md", "conversations.md", "topics/career.md", "topics/finance.md"}
    assert "SIP plan" in (out / "conversations.md").read_text()
    assert stats["memories"] == 2 and stats["goals_added"] == 1
    mems = db.list_memories()
    assert any("Saved by Jarvis" in m["content"] for m in mems)
    assert not any("4111" in m["content"] for m in mems)
    assert search_notes(out, "salary")

    # Running again reuses the cache (no new Claude calls) and replaces, not duplicates, imported memories.
    n = len(client.calls)
    Importer(db, settings, client).run(load_export(_export_zip(), "Sharad"))
    assert len(client.calls) == n
    assert len([m for m in db.list_memories() if m.get("source") == SOURCE]) == 2
    assert len(db.list_goals("all")) == 1

    # Jarvis is told about the notes and can read them.
    prompt = build_system_prompt(db, settings, "jarvis")
    assert "read_notes" in prompt and "finance" in prompt
    ex = ToolExecutor(db, settings)
    text, err = ex.run("read_notes", {"name": "profile"})
    assert not err and "About Sharad" in text
    text, err = ex.run("read_notes", {"query": "SIP"})
    assert not err and "conversations.md" in text


def test_import_over_the_web_api(settings):
    client = FakeImportClient()
    jarvis = Jarvis(Database(settings.db_path), settings, client=client)
    web = TestClient(create_app(settings, jarvis))
    assert web.get("/api/import").json()["state"] == "idle"
    r = web.post("/api/import/upload", content=b"garbage")
    assert r.status_code == 400
    r = web.post("/api/import/upload", content=_export_zip())
    assert r.status_code == 200 and r.json()["state"] == "ready" and r.json()["estimate"]["conversations"] == 2

    job = web.app.state.import_job
    r = web.post("/api/import/start")
    assert r.status_code == 200
    for t in threading.enumerate():
        if t.name == "claude-import":
            t.join(30)
    st = web.get("/api/import").json()
    assert st["state"] == "done", st
    assert not job.upload.exists()  # raw export removed once distilled
    assert "profile.md" in st["notes"]
    assert web.get("/api/notes/profile.md").text.startswith("# About Sharad")
    assert web.get("/api/notes/../j.db").status_code == 404
    z = zipfile.ZipFile(io.BytesIO(web.get("/api/notes.zip").content))
    assert "jarvis-notes/topics/finance.md" in z.namelist()


def _memory_zip() -> bytes:
    files = {
        "claude-memory-2026-12-09/profile.md": '---\nname: "profile"\ndescription: "Who Sharad is"\n---\n\n- Name: Sharad Mitra\n- Lives in Bangalore\n',
        "claude-memory-2026-12-09/preferences.md": '---\nname: "preferences"\n---\n- Prefers concise bullets\n',
        "claude-memory-2026-12-09/people/neha.md": '---\nname: "neha"\ndescription: "Direct report"\n---\n- BizOps associate\n',
        "claude-memory-2026-12-09/projects/Flixr/index.md": '---\nname: "Flixr"\ndescription: "AI creative suite"\n---\n',
        "claude-memory-2026-12-09/projects/Flixr/overview.md": '---\nname: "overview"\n---\n- Runs on Cloud Run\n',
        "claude-memory-2026-12-09/topics/gaming.md": '---\nname: "gaming"\n---\n- Plays Valorant on weekends\n',
        "../evil.md": "- nope\n",
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, text in files.items():
            z.writestr(name, text)
    return buf.getvalue()


def test_claude_memory_export_loads_without_claude(settings):
    client = FakeImportClient()
    jarvis = Jarvis(Database(settings.db_path), settings, client=client)
    jarvis.db.add_memory("other", "Saved in chat", 3)
    web = TestClient(create_app(settings, jarvis))
    for _ in range(2):  # loading again replaces, doesn't duplicate
        st = web.post("/api/import/upload", content=_memory_zip()).json()
        assert st["state"] == "done" and st["result"]["kind"] == "memory"
    assert not client.calls
    mems = [m["content"] for m in jarvis.db.list_memories()]
    assert "Saved in chat" in mems
    assert any("Lives in Bangalore" in m for m in mems)
    assert any("Neha" in m and "BizOps" in m for m in mems)
    assert any('project "Flixr"' in m and "AI creative suite" in m for m in mems)
    assert not any("nope" in m for m in mems)
    assert len([m for m in jarvis.db.list_memories() if m.get("source") == "claude-memory"]) == len(mems) - 1
    assert "claude-memory/projects/Flixr/overview.md" in st["notes"]
    assert not (settings.import_dir.parent / "evil.md").exists()
    assert "Cloud Run" in web.get("/api/notes/claude-memory/projects/Flixr/overview.md").text
    prompt = build_system_prompt(jarvis.db, settings, "jarvis")
    assert "Claude's own memory files" in prompt and "Flixr" in prompt
