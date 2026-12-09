"""Tools Jarvis can call: long-term memory, goals and a simple money log.

Tool inputs are streamed eagerly, so the API does not validate them; every handler
validates its own input and returns an error message that Claude can read and fix.
"""

from __future__ import annotations

import json
import re
from datetime import date
from typing import Any, Callable

from .config import Settings
from .db import GOAL_AREAS, GOAL_STATUSES, MEMORY_CATEGORIES, Database
from .importer import note_files, note_path, search_notes
from .prompts import local_now


class ToolInputError(ValueError):
    pass


def _tool(name: str, description: str, properties: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {
        "name": name,
        "description": description,
        "eager_input_streaming": True,
        "input_schema": {
            "type": "object",
            "properties": properties,
            "required": required,
            "additionalProperties": False,
        },
    }


CUSTOM_TOOLS: list[dict[str, Any]] = [
    _tool(
        "remember",
        "Save one lasting fact about the user to long-term memory (a goal's context, a preference, a person in "
        "their life, their work, money situation, routines, what motivates them). One clear, self-contained fact "
        "per call. Never store passwords, card or account numbers, or ID numbers.",
        {
            "category": {"type": "string", "enum": MEMORY_CATEGORIES},
            "content": {"type": "string", "description": "The fact, written so it makes sense on its own later."},
            "importance": {"type": "integer", "minimum": 1, "maximum": 5, "description": "5 = core to who they are."},
        },
        ["category", "content"],
    ),
    _tool(
        "update_memory",
        "Replace the text of an existing memory that has changed or was imprecise.",
        {"memory_id": {"type": "integer"}, "content": {"type": "string"}},
        ["memory_id", "content"],
    ),
    _tool(
        "forget",
        "Delete a memory that is wrong, outdated, or that the user asked you to forget.",
        {"memory_id": {"type": "integer"}},
        ["memory_id"],
    ),
    _tool(
        "recall",
        "Search long-term memory by keywords, optionally within one category.",
        {
            "query": {"type": "string"},
            "category": {"type": "string", "enum": MEMORY_CATEGORIES},
        },
        ["query"],
    ),
    _tool(
        "add_goal",
        "Start tracking a goal the user has committed to.",
        {
            "title": {"type": "string", "description": "Outcome-focused, e.g. 'Build a 6-month emergency fund'."},
            "area": {"type": "string", "enum": GOAL_AREAS},
            "why": {"type": "string", "description": "Why it matters to them, in their words if possible."},
            "target_date": {"type": "string", "description": "YYYY-MM-DD, if there is one."},
            "next_step": {"type": "string", "description": "The very next concrete action."},
        },
        ["title", "area"],
    ),
    _tool(
        "update_goal",
        "Log progress on a goal, change its next step or target date, or change its status.",
        {
            "goal_id": {"type": "integer"},
            "progress_note": {"type": "string"},
            "next_step": {"type": "string"},
            "target_date": {"type": "string", "description": "YYYY-MM-DD"},
            "status": {"type": "string", "enum": GOAL_STATUSES},
        },
        ["goal_id"],
    ),
    _tool(
        "list_goals",
        "List the user's goals with their latest progress notes.",
        {"status": {"type": "string", "enum": GOAL_STATUSES + ["all"]}},
        [],
    ),
    _tool(
        "log_transaction",
        "Record money the user spent or received.",
        {
            "kind": {"type": "string", "enum": ["expense", "income"]},
            "amount": {"type": "number", "exclusiveMinimum": 0},
            "category": {"type": "string", "description": "e.g. groceries, rent, salary, travel, eating out."},
            "note": {"type": "string"},
            "date": {"type": "string", "description": "YYYY-MM-DD; defaults to today."},
            "currency": {"type": "string", "description": "ISO code; defaults to the user's currency."},
        },
        ["kind", "amount", "category"],
    ),
    _tool(
        "finance_summary",
        "Summarise logged income and spending between two dates (defaults to the current month so far).",
        {
            "start_date": {"type": "string", "description": "YYYY-MM-DD"},
            "end_date": {"type": "string", "description": "YYYY-MM-DD"},
        },
        [],
    ),
    _tool(
        "read_notes",
        "Read the notes from the user's past with Claude (before Jarvis): notes distilled from their conversations "
        "(profile, one file per topic, a dated catalogue of every conversation) and Claude's own memory files about "
        "them (claude-memory/: profile, preferences, people, areas, topics, projects). Give `query` to search all "
        "notes by keywords, `name` to read one file (e.g. 'profile', 'career', 'claude-memory/projects/X/overview.md'), "
        "or neither to list the files.",
        {
            "name": {"type": "string"},
            "query": {"type": "string"},
        },
        [],
    ),
]


def build_tools(settings: Settings) -> list[dict[str, Any]]:
    """The full, fixed tool list. Kept identical across requests so the prompt cache holds."""
    tools: list[dict[str, Any]] = list(CUSTOM_TOOLS)
    if settings.web_search:
        tools.append(
            {
                "type": "web_search_20260318",
                "name": "web_search",
                "max_uses": 5,
                "user_location": {"type": "approximate", "timezone": settings.timezone},
            }
        )
    return tools


# ---- validation helpers -----------------------------------------------------

_SCHEMAS = {t["name"]: t["input_schema"] for t in CUSTOM_TOOLS}
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _validate(name: str, args: Any) -> dict[str, Any]:
    if not isinstance(args, dict):
        raise ToolInputError("Input must be a JSON object.")
    schema = _SCHEMAS[name]
    props = schema["properties"]
    for key in schema["required"]:
        if key not in args or args[key] in (None, ""):
            raise ToolInputError(f"Missing required field '{key}'.")
    for key, value in args.items():
        if key not in props:
            raise ToolInputError(f"Unknown field '{key}'.")
        spec = props[key]
        kind = spec.get("type")
        if kind == "string" and not isinstance(value, str):
            raise ToolInputError(f"'{key}' must be a string.")
        if kind == "integer" and (not isinstance(value, int) or isinstance(value, bool)):
            raise ToolInputError(f"'{key}' must be an integer.")
        if kind == "number" and (not isinstance(value, (int, float)) or isinstance(value, bool)):
            raise ToolInputError(f"'{key}' must be a number.")
        if "enum" in spec and value not in spec["enum"]:
            raise ToolInputError(f"'{key}' must be one of: {', '.join(spec['enum'])}.")
        if "minimum" in spec and value < spec["minimum"]:
            raise ToolInputError(f"'{key}' must be at least {spec['minimum']}.")
        if "maximum" in spec and value > spec["maximum"]:
            raise ToolInputError(f"'{key}' must be at most {spec['maximum']}.")
        if "exclusiveMinimum" in spec and value <= spec["exclusiveMinimum"]:
            raise ToolInputError(f"'{key}' must be greater than {spec['exclusiveMinimum']}.")
    for key in ("date", "target_date", "start_date", "end_date"):
        if key in args:
            if not _DATE_RE.match(args[key]):
                raise ToolInputError(f"'{key}' must be YYYY-MM-DD.")
            try:
                date.fromisoformat(args[key])
            except ValueError as e:
                raise ToolInputError(f"'{key}' is not a real date.") from e
    return args


_SENSITIVE = re.compile(r"\b(?:\d[ -]?){12,19}\b|password|passcode|\bpin\b|\bcvv\b", re.IGNORECASE)


# ---- executor ---------------------------------------------------------------

class ToolExecutor:
    def __init__(self, db: Database, settings: Settings):
        self.db = db
        self.settings = settings
        self._handlers: dict[str, Callable[[dict[str, Any]], Any]] = {
            "remember": self._remember,
            "update_memory": self._update_memory,
            "forget": self._forget,
            "recall": self._recall,
            "add_goal": self._add_goal,
            "update_goal": self._update_goal,
            "list_goals": self._list_goals,
            "log_transaction": self._log_transaction,
            "finance_summary": self._finance_summary,
            "read_notes": self._read_notes,
        }

    def run(self, name: str, args: Any) -> tuple[str, bool]:
        """Returns (result text, is_error)."""
        if name not in self._handlers:
            return f"Unknown tool '{name}'.", True
        try:
            result = self._handlers[name](_validate(name, args))
        except ToolInputError as e:
            return f"Invalid input: {e}", True
        except Exception as e:  # keep the conversation alive; let Claude see what went wrong
            return f"Tool failed: {type(e).__name__}: {e}", True
        return (result if isinstance(result, str) else json.dumps(result, ensure_ascii=False, default=str)), False

    @staticmethod
    def activity_label(name: str, args: Any) -> str:
        a = args if isinstance(args, dict) else {}
        return {
            "remember": "Saved to memory",
            "update_memory": "Updated a memory",
            "forget": "Forgot a memory",
            "recall": "Searched memory",
            "add_goal": f"New goal: {a.get('title', '')}".strip(),
            "update_goal": "Updated a goal",
            "list_goals": "Checked goals",
            "log_transaction": f"Logged {a.get('kind', 'transaction')}",
            "finance_summary": "Reviewed money log",
            "read_notes": "Checked past notes",
        }.get(name, name)

    def _today(self) -> str:
        return local_now(self.settings).date().isoformat()

    def _remember(self, a: dict[str, Any]) -> str:
        if _SENSITIVE.search(a["content"]):
            raise ToolInputError("This looks like a secret or account number. Don't store it.")
        mid = self.db.add_memory(a["category"], a["content"].strip(), int(a.get("importance", 3)))
        return f"Saved as memory #{mid}."

    def _update_memory(self, a: dict[str, Any]) -> str:
        if _SENSITIVE.search(a["content"]):
            raise ToolInputError("This looks like a secret or account number. Don't store it.")
        ok = self.db.update_memory(a["memory_id"], a["content"].strip())
        return f"Memory #{a['memory_id']} updated." if ok else f"No memory #{a['memory_id']}."

    def _forget(self, a: dict[str, Any]) -> str:
        ok = self.db.delete_memory(a["memory_id"])
        return f"Memory #{a['memory_id']} deleted." if ok else f"No memory #{a['memory_id']}."

    def _recall(self, a: dict[str, Any]) -> Any:
        hits = self.db.search_memories(a["query"], a.get("category"))
        if not hits:
            return "No matching memories."
        return [{"id": h["id"], "category": h["category"], "content": h["content"], "updated": h["updated_at"][:10]}
                for h in hits]

    def _add_goal(self, a: dict[str, Any]) -> str:
        gid = self.db.add_goal(a["title"].strip(), a["area"], a.get("why"), a.get("target_date"), a.get("next_step"))
        return f"Tracking goal #{gid}."

    def _update_goal(self, a: dict[str, Any]) -> str:
        ok = self.db.update_goal(
            a["goal_id"], status=a.get("status"), next_step=a.get("next_step"),
            target_date=a.get("target_date"), progress_note=a.get("progress_note"),
        )
        return f"Goal #{a['goal_id']} updated." if ok else f"No goal #{a['goal_id']}."

    def _list_goals(self, a: dict[str, Any]) -> Any:
        goals = self.db.list_goals(a.get("status", "active"))
        return goals or "No goals with that status."

    def _log_transaction(self, a: dict[str, Any]) -> str:
        tid = self.db.add_transaction(
            a["kind"], float(a["amount"]), (a.get("currency") or self.settings.currency).upper(),
            a["category"].strip().lower(), a.get("note"), a.get("date") or self._today(),
        )
        return f"Logged as transaction #{tid}."

    def _finance_summary(self, a: dict[str, Any]) -> Any:
        today = self._today()
        start = a.get("start_date") or today[:8] + "01"
        end = a.get("end_date") or today
        return self.db.finance_summary(start, end)

    def _read_notes(self, a: dict[str, Any]) -> Any:
        root = self.settings.import_dir
        files = note_files(root)
        if not files:
            return "No notes yet. The user can import their Claude history from the app's menu."
        if a.get("query"):
            hits = search_notes(root, a["query"])
            return hits or f"Nothing matched. Files: {', '.join(files)}"
        if a.get("name"):
            path = note_path(root, a["name"])
            if not path:
                return f"No note called '{a['name']}'. Files: {', '.join(files)}"
            text = path.read_text()
            return text if len(text) <= 60000 else text[:60000] + "\n[… cut; search with `query` for the rest]"
        return {"files": files}
