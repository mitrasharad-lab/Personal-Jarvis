"""`jarvis-import`: distil a claude.ai data export into notes and memory from the command line.

    jarvis-import ~/Downloads/claude-export.zip            # local Jarvis (JARVIS_DB_PATH)
    jarvis-import export.zip --server https://your-jarvis.up.railway.app   # upload to the live app instead
"""

from __future__ import annotations

import argparse
import base64
import getpass
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from .config import Settings


def main() -> None:
    p = argparse.ArgumentParser(prog="jarvis-import", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("export", type=Path, nargs="+",
                   help="the export .zip file(s) from claude.ai: conversations-000.zip, projects-000.zip, "
                        "memories-000.zip, the older single .zip, a conversations.json, or a claude-memory .zip")
    p.add_argument("--out", type=Path, help="folder for the notes (default: next to the database)")
    p.add_argument("--no-memory", action="store_true", help="write the notes only; don't change Jarvis's memory")
    p.add_argument("--server", help="send the export to a running Jarvis (e.g. on Railway) instead of importing here")
    p.add_argument("--yes", "-y", action="store_true", help="don't ask before spending API credit")
    args = p.parse_args()
    for f in args.export:
        if not f.exists():
            sys.exit(f"Not found: {f}")
    if args.server:
        return _remote(args)

    import anthropic

    from .db import Database
    from .importer import Importer, load_export

    settings = Settings.from_env()
    user = settings.user_name if settings.user_name != "there" else "User"
    from .memory_export import is_memory_export, load_memory_export

    rest = []
    for f in args.export:
        raw = f.read_bytes()
        if is_memory_export(raw):
            out = args.out or settings.import_dir
            r = load_memory_export(raw, Database(settings.db_path), out, user)
            print(f"Loaded Claude's memory export {f.name}: {r['files']} files kept as notes in {r['folder']}, "
                  f"{r['memories']} memories added.")
        else:
            rest.append(f)
    if not rest:
        return
    try:
        export = load_export(rest, user)
    except ValueError as e:
        sys.exit(str(e))
    _show_estimate(export.estimate())
    if not args.yes and input("Start the import? [y/N] ").strip().lower() not in {"y", "yes"}:
        return
    db = Database(settings.db_path)
    imp = Importer(db, settings, anthropic.Anthropic(), args.out,
                   progress=lambda s, d, t: print(f"\r{s}: {d}/{t}   ", end="", flush=True))
    stats = imp.run(export, apply=not args.no_memory)
    print()
    print(f"Done. Notes are in {stats['folder']}")
    print(f"{stats['memories']} memories loaded, {stats['goals_added']} goals added.")


def _show_estimate(e: dict) -> None:
    print(f"{e['conversations']} conversations, {e['messages']} messages, {e['first_date']} to {e['last_date']}.")
    if e.get("extra_sources"):
        print("Also: " + ", ".join(e["extra_sources"]))
    print(f"Estimated Claude API cost: about ${e['est_cost_usd']} (≈{e['est_input_tokens']:,} input tokens).")


def _remote(args: argparse.Namespace) -> None:
    base = args.server.rstrip("/")
    user = os.getenv("JARVIS_USERNAME", "")
    pw = os.getenv("JARVIS_PASSWORD") or getpass.getpass("Jarvis password: ")
    auth = "Basic " + base64.b64encode(f"{user}:{pw}".encode()).decode()

    def call(path: str, data: bytes | None = None, method: str = "GET", name: str = "") -> dict:
        headers = {"Authorization": auth, **({"X-Filename": name} if name else {})}
        req = urllib.request.Request(base + path, data=data, method=method, headers=headers)
        with urllib.request.urlopen(req, timeout=600) as res:
            return json.loads(res.read())

    status: dict = {}
    for f in args.export:
        print(f"Uploading {f.name}…")
        try:
            status = call("/api/import/upload", f.read_bytes(), "POST", f.name)
        except urllib.error.HTTPError as e:
            print("  " + json.loads(e.read() or b"{}").get("detail", str(e)))
            continue
        if status.get("state") == "done" and (status.get("result") or {}).get("kind") == "memory":
            r = status["result"]
            print(f"  Loaded Claude's memory export: {r['files']} files, {r['memories']} memories.")
    if status.get("state") != "ready":
        return
    _show_estimate(status["estimate"])
    if not args.yes and input("Start the import? [y/N] ").strip().lower() not in {"y", "yes"}:
        return
    status = call("/api/import/start", b"", "POST")
    while status.get("state") == "running":
        prog = status.get("progress") or {}
        print(f"\r{prog.get('stage', '')}: {prog.get('done', 0)}/{prog.get('total', 0)}   ", end="", flush=True)
        time.sleep(5)
        status = call("/api/import")
    print()
    if status.get("state") == "done":
        r = status["result"]
        print(f"Done: {r['memories']} memories loaded, {r['goals_added']} goals added. Open the app to read the notes.")
    else:
        sys.exit(status.get("error") or "The import did not finish.")


if __name__ == "__main__":
    main()
