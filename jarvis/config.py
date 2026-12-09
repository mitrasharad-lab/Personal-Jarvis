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
    azure_speech_key: str = ""
    azure_speech_region: str = ""
    azure_voice_en: str = "en-IN-NeerjaNeural"
    azure_voice_hi: str = "hi-IN-SwaraNeural"
    max_tool_rounds: int = 12
    notes_dir: Path | None = None

    @property
    def import_dir(self) -> Path:
        """Where imported Claude history notes live: next to the database (on Railway, the /data volume)."""
        return self.notes_dir or self.db_path.parent / "claude-history"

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
            azure_speech_key=os.getenv("AZURE_SPEECH_KEY", "").strip(),
            azure_speech_region=os.getenv("AZURE_SPEECH_REGION", "").strip(),
            azure_voice_en=os.getenv("JARVIS_VOICE_EN", "").strip() or "en-IN-NeerjaNeural",
            azure_voice_hi=os.getenv("JARVIS_VOICE_HI", "").strip() or "hi-IN-SwaraNeural",
            notes_dir=Path(os.environ["JARVIS_NOTES_DIR"]) if os.getenv("JARVIS_NOTES_DIR", "").strip() else None,
        )
