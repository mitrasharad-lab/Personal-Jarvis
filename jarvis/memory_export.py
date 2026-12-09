"""Load Claude's own memory export (a .zip of small Markdown files) into Jarvis.

claude.ai can export what Claude remembers as a folder of Markdown files, each with a short
front matter (name, description) and bullet points:

    claude-memory-YYYY-MM-DD/
      profile.md, preferences.md
      people/<person>.md
      areas/<area>.md
      topics/<topic>.md
      projects/<project>/index.md, overview.md, people/<person>.md, ...

That is already distilled, so no Claude call is needed: the files are kept as notes Jarvis can
read (`claude-memory/...` in the import folder), and the key points become memories:
- every bullet of profile.md and preferences.md, as its own memory
- one memory per person, area, topic and project, built from its description and bullets
Memories from this source are tagged `claude-memory`, so loading a newer export replaces them
without touching memories from chat or from a conversations import.
"""

from __future__ import annotations

import io
import re
import shutil
import zipfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from .db import Database

SOURCE = "claude-memory"
FOLDER = "claude-memory"
MAX_FILES = 2000
MAX_BYTES = 20_000_000
MAX_MEMORY_CHARS = 600

_SECRETS = re.compile(r"\b(?:\d[ -]?){12,19}\b|password|passcode|\bpin\b|\bcvv\b|aadhaar|api[_ ]?key\s*[:=]",
                      re.IGNORECASE)


@dataclass
class MemoryFile:
    path: str          # relative to the export's top folder, e.g. "projects/Flixr/overview.md"
    name: str
    description: str
    bullets: list[str]
    body: str          # the whole file, as written


def is_memory_export(raw: bytes) -> bool:
    """A zip with Markdown files and no conversations.json."""
    if raw[:2] != b"PK":
        return False
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            names = [PurePosixPath(i.filename).name for i in z.infolist() if not i.is_dir()]
    except zipfile.BadZipFile:
        return False
    return "conversations.json" not in names and any(n.endswith(".md") for n in names)


def _front_matter(text: str) -> tuple[dict[str, str], str]:
    meta: dict[str, str] = {}
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n?", text, re.DOTALL)
    if not m:
        return meta, text
    for line in m.group(1).splitlines():
        key, sep, value = line.partition(":")
        if sep:
            meta[key.strip().lower()] = value.strip().strip('"').strip("'")
    return meta, text[m.end():]


def _safe(name: str) -> bool:
    """Relative, no climbing out, no hidden files or folders (version history and the like)."""
    if name.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", name):
        return False
    return all(s not in ("", ".", "..") and not s.startswith(".") for s in PurePosixPath(name).parts)


def read_memory_export(raw: bytes) -> list[MemoryFile]:
    files: list[MemoryFile] = []
    total = 0
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        infos = [i for i in z.infolist() if not i.is_dir() and i.filename.endswith(".md") and _safe(i.filename)]
        if len(infos) > MAX_FILES:
            raise ValueError(f"The export has more than {MAX_FILES} files.")
        parts = [PurePosixPath(i.filename).parts for i in infos]
        # drop the shared top folder (claude-memory-YYYY-MM-DD/) if every file is inside it
        strip = 1 if parts and all(len(p) > 1 and p[0] == parts[0][0] for p in parts) else 0
        for info, p in zip(infos, parts):
            rel = p[strip:]
            if not rel:
                continue
            total += info.file_size
            if total > MAX_BYTES:
                raise ValueError("The export is too large.")
            text = z.read(info).decode("utf-8", errors="replace")
            meta, body = _front_matter(text)
            bullets = [re.sub(r"^\s*[-*]\s+", "", line).strip() for line in body.splitlines()
                       if re.match(r"^\s*[-*]\s+\S", line)]
            files.append(MemoryFile(
                path="/".join(rel),
                name=meta.get("name") or PurePosixPath(rel[-1]).stem,
                description=meta.get("description", ""),
                bullets=bullets,
                body=text,
            ))
    if not files:
        raise ValueError("No Markdown files found in the memory export.")
    return sorted(files, key=lambda f: f.path)


def _category(path: str, text: str) -> str:
    low = f"{path} {text}".lower()
    if re.search(r"\b(kr|okr|review|promotion|appraisal|career|resume|self-review)\b", low):
        return "career"
    if re.search(r"parlour|flixr|startup|business|website|app\b|launch|brand", low):
        return "business"
    if re.search(r"opex|wfp|zynga|studio|headcount|vendor|intake|tooling|recent-work", low):
        return "work"
    if re.search(r"rent|apartment|loan|invest|salary|car-swap|budget|tax|finance", low):
        return "finance"
    if re.search(r"journal|routine|habit|health|fitness", low):
        return "routine"
    if re.search(r"learn|course|study", low):
        return "learning"
    return "other"


def _clip(s: str) -> str:
    return s if len(s) <= MAX_MEMORY_CHARS else s[: MAX_MEMORY_CHARS - 1].rstrip() + "…"


def memories_from(files: list[MemoryFile], user: str) -> list[tuple[str, str, int]]:
    rows: list[tuple[str, str, int]] = []
    by_path = {f.path: f for f in files}
    for f in files:
        top = f.path.split("/")[0]
        if f.path in ("profile.md", "preferences.md"):
            cat = "profile" if f.path == "profile.md" else "preference"
            for b in f.bullets:
                text = b if user.split()[0].lower() in b.lower() else f"{user}: {b}"
                rows.append((cat, _clip(text), 5))
            continue
        label = f.name.split("/")[-1].replace("-", " ").strip()
        label = label[:1].upper() + label[1:]
        detail = "; ".join(f.bullets)
        if "/people/" in f"/{f.path}" or top == "people":
            project = f.path.split("/")[1] if top == "projects" else ""
            who = label
            head = f"{who} ({f.description})" if f.description else who
            ctx = f" [in the {project} project]" if project else ""
            rows.append(("relationships", _clip(f"Person in {user}'s life{ctx}: {head}. {detail}".strip()), 3))
        elif top == "projects":
            parts = f.path.split("/")
            if parts[-1] != "index.md":
                continue  # project detail files stay as notes; the index gives one memory per project
            project = parts[1]
            subfiles = [p for p in by_path if p.startswith(f"projects/{project}/") and p != f.path]
            desc = f.description if f.description and f.description != project else ""
            text = f"{user}'s project \"{project}\"" + (f": {desc}" if desc else "")
            if detail:
                text += f". {detail}"
            if subfiles:
                text += " (details in read_notes under claude-memory/projects/" + project + "/)"
            rows.append((_category(f.path, text), _clip(text), 4))
        else:
            if not detail and not f.description:
                continue
            head = f"{user} · {label}" + (f" ({f.description})" if f.description else "")
            rows.append((_category(f.path, head + detail), _clip(f"{head}: {detail}" if detail else head), 3 if top == "areas" else 2))
    return [r for r in rows if not _SECRETS.search(r[1])]


def load_memory_export(raw: bytes, db: Database, out_dir: Path, user: str) -> dict[str, int | str]:
    files = read_memory_export(raw)
    rows = memories_from(files, user)

    target = out_dir / FOLDER
    tmp = out_dir / f".{FOLDER}.new"
    if tmp.exists():
        shutil.rmtree(tmp)
    for f in files:
        dest = tmp.joinpath(*f.path.split("/"))
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(f.body)
    if target.exists():
        shutil.rmtree(target)
    tmp.rename(target)

    db.replace_source_memories(SOURCE, rows)
    return {"kind": "memory", "files": len(files), "memories": len(rows), "goals_added": 0, "folder": str(target)}
