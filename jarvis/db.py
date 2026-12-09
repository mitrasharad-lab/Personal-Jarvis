"""SQLite storage: conversations, the message log, long-term memory, goals and a money log.

Conversation history is append-only: messages are only ever added, never edited,
which keeps the prompt cache warm and keeps Claude's thinking blocks valid.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

SCHEMA = """
CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL DEFAULT 'New conversation',
    mode TEXT NOT NULL DEFAULT 'jarvis',
    system_prompt TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,          -- JSON: exactly what is sent back to the API
    display_text TEXT,              -- what the chat UI shows (NULL = hidden, e.g. tool results)
    activity TEXT,                  -- JSON list of tool activity labels, for the UI
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS memories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    content TEXT NOT NULL,
    importance INTEGER NOT NULL DEFAULT 3,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS goals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    area TEXT NOT NULL,
    why TEXT,
    target_date TEXT,
    next_step TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS goal_updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('expense', 'income')),
    amount REAL NOT NULL,
    currency TEXT NOT NULL,
    category TEXT NOT NULL,
    note TEXT,
    occurred_on TEXT NOT NULL,
    created_at TEXT NOT NULL
);
"""

MEMORY_CATEGORIES = [
    "profile", "preference", "work", "career", "finance", "health",
    "relationships", "learning", "business", "routine", "other",
]
GOAL_AREAS = ["career", "finance", "health", "learning", "business", "relationships", "personal", "other"]
GOAL_STATUSES = ["active", "paused", "done", "dropped"]


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Database:
    def __init__(self, path: Path | str):
        self.path = Path(path)
        if str(self.path) != ":memory:":
            self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA foreign_keys = ON")
        self._conn.executescript(SCHEMA)
        cols = {r[1] for r in self._conn.execute("PRAGMA table_info(memories)")}
        if "source" not in cols:  # added with the Claude history import; NULL = saved by Jarvis in chat
            self._conn.execute("ALTER TABLE memories ADD COLUMN source TEXT")
        self._conn.commit()

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            try:
                yield self._conn
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise

    def query(self, sql: str, params: tuple = ()) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(r) for r in self._conn.execute(sql, params).fetchall()]

    # ---- conversations -------------------------------------------------

    def create_conversation(self, mode: str, system_prompt: str, title: str = "New conversation") -> int:
        ts = now_iso()
        with self.tx() as c:
            cur = c.execute(
                "INSERT INTO conversations (title, mode, system_prompt, created_at, updated_at) VALUES (?,?,?,?,?)",
                (title, mode, system_prompt, ts, ts),
            )
            return int(cur.lastrowid)

    def get_conversation(self, conv_id: int) -> dict[str, Any] | None:
        rows = self.query("SELECT * FROM conversations WHERE id = ?", (conv_id,))
        return rows[0] if rows else None

    def list_conversations(self, limit: int = 50) -> list[dict[str, Any]]:
        return self.query(
            "SELECT id, title, mode, created_at, updated_at FROM conversations ORDER BY updated_at DESC LIMIT ?",
            (limit,),
        )

    def update_conversation(self, conv_id: int, *, title: str | None = None, mode: str | None = None) -> None:
        with self.tx() as c:
            if title is not None:
                c.execute("UPDATE conversations SET title = ? WHERE id = ?", (title, conv_id))
            if mode is not None:
                c.execute("UPDATE conversations SET mode = ? WHERE id = ?", (mode, conv_id))

    def delete_conversation(self, conv_id: int) -> bool:
        with self.tx() as c:
            return c.execute("DELETE FROM conversations WHERE id = ?", (conv_id,)).rowcount > 0

    # ---- messages (append-only) -----------------------------------------

    def append_messages(self, conv_id: int, items: list[dict[str, Any]]) -> None:
        """items: dicts with role, content (list/str), optional display_text and activity."""
        ts = now_iso()
        with self.tx() as c:
            for m in items:
                c.execute(
                    "INSERT INTO messages (conversation_id, role, content, display_text, activity, created_at)"
                    " VALUES (?,?,?,?,?,?)",
                    (
                        conv_id,
                        m["role"],
                        json.dumps(m["content"], ensure_ascii=False),
                        m.get("display_text"),
                        json.dumps(m["activity"]) if m.get("activity") else None,
                        ts,
                    ),
                )
            c.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (ts, conv_id))

    def api_messages(self, conv_id: int) -> list[dict[str, Any]]:
        rows = self.query("SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id", (conv_id,))
        return [{"role": r["role"], "content": json.loads(r["content"])} for r in rows]

    def display_messages(self, conv_id: int) -> list[dict[str, Any]]:
        rows = self.query(
            "SELECT id, role, display_text, activity, created_at FROM messages"
            " WHERE conversation_id = ? AND display_text IS NOT NULL ORDER BY id",
            (conv_id,),
        )
        for r in rows:
            r["activity"] = json.loads(r["activity"]) if r["activity"] else []
        return rows

    def last_message_time(self, conv_id: int) -> str | None:
        rows = self.query("SELECT MAX(created_at) AS t FROM messages WHERE conversation_id = ?", (conv_id,))
        return rows[0]["t"] if rows else None

    # ---- memories -------------------------------------------------------

    def add_memory(self, category: str, content: str, importance: int = 3) -> int:
        ts = now_iso()
        with self.tx() as c:
            cur = c.execute(
                "INSERT INTO memories (category, content, importance, created_at, updated_at) VALUES (?,?,?,?,?)",
                (category, content, importance, ts, ts),
            )
            return int(cur.lastrowid)

    def replace_source_memories(self, source: str, rows: list[tuple[str, str, int]]) -> None:
        """Swap every memory from one import source for a new set, in one transaction."""
        ts = now_iso()
        with self.tx() as c:
            c.execute("DELETE FROM memories WHERE source = ?", (source,))
            c.executemany(
                "INSERT INTO memories (category, content, importance, created_at, updated_at, source)"
                " VALUES (?,?,?,?,?,?)",
                [(cat, content, imp, ts, ts, source) for cat, content, imp in rows],
            )

    def update_memory(self, memory_id: int, content: str) -> bool:
        with self.tx() as c:
            return c.execute(
                "UPDATE memories SET content = ?, updated_at = ? WHERE id = ?", (content, now_iso(), memory_id)
            ).rowcount > 0

    def delete_memory(self, memory_id: int) -> bool:
        with self.tx() as c:
            return c.execute("DELETE FROM memories WHERE id = ?", (memory_id,)).rowcount > 0

    def list_memories(self, category: str | None = None) -> list[dict[str, Any]]:
        if category:
            return self.query(
                "SELECT * FROM memories WHERE category = ? ORDER BY importance DESC, updated_at DESC", (category,)
            )
        return self.query("SELECT * FROM memories ORDER BY importance DESC, updated_at DESC")

    def search_memories(self, query: str, category: str | None = None, limit: int = 20) -> list[dict[str, Any]]:
        words = [w for w in query.lower().split() if len(w) > 2] or [query.lower()]
        clauses = " OR ".join(["LOWER(content) LIKE ?"] * len(words))
        params: list[Any] = [f"%{w}%" for w in words]
        sql = f"SELECT * FROM memories WHERE ({clauses})"
        if category:
            sql += " AND category = ?"
            params.append(category)
        sql += " ORDER BY importance DESC, updated_at DESC LIMIT ?"
        params.append(limit)
        return self.query(sql, tuple(params))

    # ---- goals ----------------------------------------------------------

    def add_goal(self, title: str, area: str, why: str | None, target_date: str | None, next_step: str | None) -> int:
        ts = now_iso()
        with self.tx() as c:
            cur = c.execute(
                "INSERT INTO goals (title, area, why, target_date, next_step, status, created_at, updated_at)"
                " VALUES (?,?,?,?,?, 'active', ?, ?)",
                (title, area, why, target_date, next_step, ts, ts),
            )
            return int(cur.lastrowid)

    def update_goal(
        self, goal_id: int, *, status: str | None = None, next_step: str | None = None,
        target_date: str | None = None, progress_note: str | None = None,
    ) -> bool:
        ts = now_iso()
        with self.tx() as c:
            if not c.execute("SELECT 1 FROM goals WHERE id = ?", (goal_id,)).fetchone():
                return False
            for col, val in (("status", status), ("next_step", next_step), ("target_date", target_date)):
                if val is not None:
                    c.execute(f"UPDATE goals SET {col} = ?, updated_at = ? WHERE id = ?", (val, ts, goal_id))
            if progress_note:
                c.execute(
                    "INSERT INTO goal_updates (goal_id, note, created_at) VALUES (?,?,?)", (goal_id, progress_note, ts)
                )
                c.execute("UPDATE goals SET updated_at = ? WHERE id = ?", (ts, goal_id))
            return True

    def list_goals(self, status: str | None = "active") -> list[dict[str, Any]]:
        if status and status != "all":
            goals = self.query("SELECT * FROM goals WHERE status = ? ORDER BY updated_at DESC", (status,))
        else:
            goals = self.query("SELECT * FROM goals ORDER BY status, updated_at DESC")
        for g in goals:
            g["recent_updates"] = self.query(
                "SELECT note, created_at FROM goal_updates WHERE goal_id = ? ORDER BY id DESC LIMIT 3", (g["id"],)
            )
        return goals

    # ---- money log ------------------------------------------------------

    def add_transaction(
        self, kind: str, amount: float, currency: str, category: str, note: str | None, occurred_on: str
    ) -> int:
        with self.tx() as c:
            cur = c.execute(
                "INSERT INTO transactions (kind, amount, currency, category, note, occurred_on, created_at)"
                " VALUES (?,?,?,?,?,?,?)",
                (kind, amount, currency, category, note, occurred_on, now_iso()),
            )
            return int(cur.lastrowid)

    def finance_summary(self, start: str, end: str) -> dict[str, Any]:
        rows = self.query(
            "SELECT kind, currency, category, SUM(amount) AS total, COUNT(*) AS n FROM transactions"
            " WHERE occurred_on BETWEEN ? AND ? GROUP BY kind, currency, category ORDER BY total DESC",
            (start, end),
        )
        totals: dict[str, dict[str, float]] = {}
        for r in rows:
            t = totals.setdefault(r["currency"], {"income": 0.0, "expense": 0.0})
            t[r["kind"]] += r["total"]
        for t in totals.values():
            t["net"] = t["income"] - t["expense"]
        recent = self.query(
            "SELECT id, kind, amount, currency, category, note, occurred_on FROM transactions"
            " WHERE occurred_on BETWEEN ? AND ? ORDER BY occurred_on DESC, id DESC LIMIT 15",
            (start, end),
        )
        return {"start": start, "end": end, "totals_by_currency": totals, "by_category": rows, "recent": recent}
