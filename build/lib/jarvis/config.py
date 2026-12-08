"""Settings, read from the environment (and a local .env file if present)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()


def _bool(value: str | None, default: bool) -> bool:
    if value is None or value.strip() == "":
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    model: str
    effort: str
    user_name: str
    timezone: str
    currency: str
    db_path: Path
    web_search: bool
    username: str
    password: str
    secret: str
    max_tool_rounds: int = 12

    @classmethod
    def from_env(cls) -> "Settings":
        effort = os.getenv("JARVIS_EFFORT", "medium").strip() or "medium"
        if effort not in {"low", "medium", "high", "xhigh", "max"}:
            effort = "medium"
        return cls(
            model=os.getenv("JARVIS_MODEL", "claude-opus-5-5").strip() or "claude-opus-5-5",
            effort=effort,
            user_name=os.getenv("JARVIS_USER_NAME", "").strip() or "there",
            timezone=os.getenv("JARVIS_TIMEZONE", "Asia/Kolkata").strip() or "Asia/Kolkata",
            currency=os.getenv("JARVIS_CURRENCY", "INR").strip() or "INR",
            db_path=Path(os.getenv("JARVIS_DB_PATH", "data/jarvis.db")),
            web_search=_bool(os.getenv("JARVIS_WEB_SEARCH"), True),
            username=os.getenv("JARVIS_USERNAME", "").strip(),
            password=os.getenv("JARVIS_PASSWORD", "").strip(),
            secret=os.getenv("JARVIS_SECRET", "").strip(),
        )
