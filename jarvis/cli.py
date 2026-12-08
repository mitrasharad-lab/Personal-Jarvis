"""Terminal chat: `jarvis` (or `python -m jarvis.cli`)."""

from __future__ import annotations

import argparse
import os
import sys
from typing import Any

from .agent import Jarvis
from .config import Settings
from .db import Database
from .prompts import DEFAULT_MODE, MODES
from .remote import RemoteJarvis


class LocalJarvis:
    """Same interface as RemoteJarvis, backed by the local database."""

    def __init__(self, settings: Settings):
        self.jarvis = Jarvis(Database(settings.db_path), settings)

    def list_conversations(self, limit: int = 50) -> list[dict[str, Any]]:
        return self.jarvis.db.list_conversations(limit)

    def new_conversation(self, mode: str) -> int:
        return self.jarvis.new_conversation(mode)

    def memories(self) -> list[dict[str, Any]]:
        return self.jarvis.db.list_memories()

    def goals(self) -> list[dict[str, Any]]:
        return self.jarvis.db.list_goals("all")

    def chat(self, conv_id: int, text: str, mode: str | None = None):
        return self.jarvis.chat(conv_id, text, mode)

HELP = """Commands:
  /mode <name>   switch coach mode ({modes})
  /new           start a fresh conversation
  /memory        show what Jarvis remembers
  /goals         show your goals
  /quit          exit"""


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Chat with your personal Jarvis.")
    parser.add_argument("--mode", default=DEFAULT_MODE, choices=list(MODES))
    parser.add_argument("--new", action="store_true", help="start a new conversation instead of continuing")
    parser.add_argument(
        "--server", default=os.getenv("JARVIS_SERVER_URL", ""),
        help="URL of your Jarvis server, to share history with your phone (or set JARVIS_SERVER_URL)",
    )
    args = parser.parse_args(argv)

    settings = Settings.from_env()
    if args.server:
        jarvis: Any = RemoteJarvis(args.server, settings.password, settings.username)
        print(f"Connected to {args.server}")
    else:
        jarvis = LocalJarvis(settings)

    convs = jarvis.list_conversations(1)
    if convs and not args.new:
        conv_id, mode = convs[0]["id"], convs[0]["mode"]
        print(f"Continuing \"{convs[0]['title']}\" ({MODES[mode]['label']}). /new for a fresh start, /help for commands.")
    else:
        mode = args.mode
        conv_id = jarvis.new_conversation(mode)
        print(f"Jarvis here ({MODES[mode]['label']}). /help for commands.")

    pending_mode: str | None = None
    while True:
        try:
            text = input("\nyou › ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            return
        if not text:
            continue
        if text.startswith("/"):
            cmd, _, arg = text.partition(" ")
            if cmd in {"/quit", "/exit"}:
                return
            if cmd == "/help":
                print(HELP.format(modes=", ".join(MODES)))
            elif cmd == "/new":
                conv_id = jarvis.new_conversation(mode)
                print("Fresh conversation started.")
            elif cmd == "/mode":
                if arg.strip() in MODES:
                    pending_mode = mode = arg.strip()
                    print(f"Mode: {MODES[mode]['label']}")
                else:
                    print("Modes: " + ", ".join(MODES))
            elif cmd == "/memory":
                for m in jarvis.memories():
                    print(f"  #{m['id']} [{m['category']}] {m['content']}")
            elif cmd == "/goals":
                for g in jarvis.goals():
                    print(f"  #{g['id']} [{g['status']}] {g['title']} -> {g.get('next_step') or ''}")
            else:
                print("Unknown command. /help for the list.")
            continue

        sys.stdout.write("\njarvis › ")
        sys.stdout.flush()
        for event in jarvis.chat(conv_id, text, pending_mode):
            if event["type"] == "text":
                sys.stdout.write(event["text"])
                sys.stdout.flush()
            elif event["type"] == "activity":
                sys.stdout.write(f"\n  · {event['text']}\n")
            elif event["type"] == "error":
                sys.stdout.write(f"\n[!] {event['text']}")
            elif event["type"] == "done":
                pending_mode = None
        print()


if __name__ == "__main__":
    main()
