"""The conversation loop: stream Claude's reply, run tools, and save the turn.

Design notes
- One frozen system prompt per conversation (see prompts.build_system_prompt). Anything that
  changes later (a mode switch, a refreshed memory view after a long gap) is appended as a
  mid-conversation `system` message, so the history stays append-only. That keeps the prompt
  cache warm and keeps Claude's thinking blocks valid when they are sent back.
- A turn is saved only when it completes, so a failed request never leaves a half-finished
  tool call in the history.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Iterator

import anthropic

from .config import Settings
from .db import Database
from .prompts import DEFAULT_MODE, MODES, build_system_prompt, local_now, memory_digest, mode_focus
from .tools import ToolExecutor, build_tools

BETAS = ["server-side-fallback-2026-07-01", "thinking-binding-controls-2026-08-01"]
STALE_AFTER = timedelta(hours=6)
VOICE_LANGS = {"en-IN": "English, Indian accent", "hi-IN": "Hindi"}
MAX_JSON_RETRIES = 2

Event = dict[str, Any]
NO_CREDENTIALS = "No Claude credentials found. Run `ant auth login`, or set ANTHROPIC_API_KEY, then restart Jarvis."


class Jarvis:
    def __init__(self, db: Database, settings: Settings, client: Any | None = None):
        self.db = db
        self.settings = settings
        self._client = client
        self.tools = build_tools(settings)
        self.executor = ToolExecutor(db, settings)

    @property
    def client(self) -> Any:
        if self._client is None:
            self._client = anthropic.Anthropic()
        return self._client

    # ---- conversations ----------------------------------------------------

    def new_conversation(self, mode: str = DEFAULT_MODE) -> int:
        mode = mode if mode in MODES else DEFAULT_MODE
        return self.db.create_conversation(mode, build_system_prompt(self.db, self.settings, mode))

    # ---- one turn ---------------------------------------------------------

    def chat(
        self, conv_id: int, user_text: str, mode: str | None = None, voice_lang: str | None = None
    ) -> Iterator[Event]:
        conv = self.db.get_conversation(conv_id)
        if conv is None:
            yield {"type": "error", "text": "Conversation not found."}
            return
        user_text = user_text.strip()
        if not user_text:
            yield {"type": "error", "text": "Empty message."}
            return

        history = self.db.api_messages(conv_id)
        stamp = local_now(self.settings).strftime("%a %d %b %Y, %H:%M %Z")
        if voice_lang in VOICE_LANGS:
            stamp += f". Spoken by voice ({VOICE_LANGS[voice_lang]}); your reply will be read aloud"
        new: list[dict[str, Any]] = [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": f"<context>Sent {stamp}</context>"},
                    {"type": "text", "text": user_text},
                ],
                "display_text": user_text,
            }
        ]
        notes = self._system_notes(conv, history, mode)
        if notes:
            new.append({"role": "system", "content": "\n\n".join(notes)})

        streamed: list[str] = []
        activity: list[str] = []
        for _round in range(self.settings.max_tool_rounds):
            response = None
            for attempt in range(MAX_JSON_RETRIES + 1):
                mark = len(streamed)
                try:
                    response = yield from self._stream_once(conv["system_prompt"], history + new, streamed)
                    break
                except ValueError:
                    # A streamed tool input was not valid JSON; ask again.
                    del streamed[mark:]
                    yield {"type": "retry"}
                    if attempt == MAX_JSON_RETRIES:
                        yield {"type": "error", "text": "Claude sent a malformed tool call. Please try again."}
                        return
                except anthropic.APIError as e:
                    yield {"type": "error", "text": _api_error_text(e)}
                    return
                except TypeError as e:
                    if "authentication" not in str(e).lower():
                        raise
                    yield {"type": "error", "text": NO_CREDENTIALS}
                    return
            assert response is not None

            if response.stop_reason == "refusal":
                yield {"type": "error", "text": "Claude declined to answer this one. Try rephrasing the request."}
                return

            content = _sanitize_content(response.to_dict()["content"])
            tool_uses = [b for b in content if b.get("type") == "tool_use"]

            if response.stop_reason == "max_tokens" and tool_uses:
                yield {"type": "error", "text": "The reply was cut off mid-action. Please try again."}
                return

            new.append({"role": "assistant", "content": content})

            if response.stop_reason == "pause_turn":
                continue  # server tool (web search) paused a long turn; send it back to resume
            if response.stop_reason != "tool_use" or not tool_uses:
                break

            results = []
            for block in tool_uses:
                text, is_error = self.executor.run(block["name"], block.get("input"))
                result: dict[str, Any] = {"type": "tool_result", "tool_use_id": block["id"], "content": text}
                if is_error:
                    result["is_error"] = True
                else:
                    label = self.executor.activity_label(block["name"], block.get("input"))
                    activity.append(label)
                    yield {"type": "activity", "text": label}
                results.append(result)
            new.append({"role": "user", "content": results})
        else:
            yield {"type": "error", "text": "That took too many steps. Please try a narrower request."}
            return

        # Attach what the UI shows to the final assistant message, then save the whole turn.
        new[-1]["display_text"] = "".join(streamed).strip() or "(no reply)"
        new[-1]["activity"] = activity
        self.db.append_messages(conv_id, new)
        if mode and mode in MODES and mode != conv["mode"]:
            self.db.update_conversation(conv_id, mode=mode)
        title = conv["title"]
        if not history:
            title = _title_from(user_text)
            self.db.update_conversation(conv_id, title=title)
        yield {"type": "done", "conversation_id": conv_id, "title": title}

    # ---- helpers ----------------------------------------------------------

    def _system_notes(self, conv: dict[str, Any], history: list[dict[str, Any]], mode: str | None) -> list[str]:
        notes: list[str] = []
        if mode and mode in MODES and mode != conv["mode"]:
            notes.append(f"The user switched modes. From now on: {mode_focus(mode, self.settings)}")
        last = self.db.last_message_time(conv["id"])
        if history and last:
            try:
                gap = datetime.now(timezone.utc) - datetime.fromisoformat(last)
            except ValueError:
                gap = timedelta(0)
            if gap > STALE_AFTER:
                notes.append(
                    "Some time has passed since the last message. Your memory may have changed in other "
                    f"conversations; here is the current view.\n<memory>\n{memory_digest(self.db, notes_dir=self.settings.import_dir)}\n</memory>"
                )
        return notes

    def _stream_once(self, system_prompt: str, messages: list[dict[str, Any]], streamed: list[str]):
        """Stream one request, yielding UI events; returns the final message (via `yield from`)."""
        api_messages = [{"role": m["role"], "content": m["content"]} for m in messages]
        with self.client.beta.messages.stream(
            model=self.settings.model,
            max_tokens=64000,
            system=[{"type": "text", "text": system_prompt}],
            messages=api_messages,
            tools=self.tools,
            thinking={"type": "adaptive", "block_binding": {"prefix_mismatch_behavior": "drop_block"}},
            output_config={"effort": self.settings.effort},
            cache_control={"type": "ephemeral"},
            fallbacks="default",
            betas=BETAS,
        ) as stream:
            for event in stream:
                etype = getattr(event, "type", None)
                if etype == "text":
                    streamed.append(event.text)
                    yield {"type": "text", "text": event.text}
                elif etype == "content_block_start":
                    block = event.content_block
                    btype = getattr(block, "type", None)
                    if btype == "thinking":
                        yield {"type": "status", "text": "Thinking…"}
                    elif btype == "server_tool_use" and getattr(block, "name", "") == "web_search":
                        yield {"type": "status", "text": "Searching the web…"}
                        yield {"type": "activity", "text": "Searched the web"}
                    elif btype == "text" and streamed and not streamed[-1].endswith("\n"):
                        streamed.append("\n\n")
                        yield {"type": "text", "text": "\n\n"}
            return stream.get_final_message()


def _sanitize_content(content: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Make an assistant turn safe to send back.

    After a mid-output fallback (a declined partial followed by a `fallback` block), the blocks
    before the last `fallback` block that the API won't accept back (thinking, tool_use, unpaired
    server tool calls) are dropped; the `fallback` block itself stays where it is.
    """
    idx = max((i for i, b in enumerate(content) if b.get("type") == "fallback"), default=-1)
    if idx <= 0:
        return content
    before = content[:idx]
    paired = {b.get("tool_use_id") for b in before if b.get("type", "").endswith("_tool_result")}
    kept = []
    for b in before:
        t = b.get("type")
        if t in {"thinking", "redacted_thinking", "tool_use"}:
            continue
        if t == "server_tool_use" and b.get("id") not in paired:
            continue
        if t not in {"text", "server_tool_use"} and not t.endswith("_tool_result"):
            continue
        kept.append(b)
    return kept + content[idx:]


def _title_from(text: str) -> str:
    line = " ".join(text.split())
    return line if len(line) <= 60 else line[:57].rstrip() + "…"


def _api_error_text(e: anthropic.APIError) -> str:
    if isinstance(e, anthropic.AuthenticationError):
        return "Claude rejected the credentials. Run `ant auth login` or check ANTHROPIC_API_KEY."
    if isinstance(e, anthropic.RateLimitError):
        return "Rate limited by the Claude API. Wait a moment and try again."
    if isinstance(e, anthropic.APIConnectionError):
        return "Couldn't reach the Claude API. Check your internet connection."
    if isinstance(e, anthropic.APIStatusError):
        return f"Claude API error ({e.status_code}): {e.message}"
    return f"Claude API error: {e}"
