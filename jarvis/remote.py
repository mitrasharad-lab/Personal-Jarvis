"""Talk to a Jarvis server over HTTP, so the terminal shares history and memory with phone and browser."""

from __future__ import annotations

import base64
import json
import urllib.error
import urllib.request
from typing import Any, Iterator


class RemoteJarvis:
    def __init__(self, base_url: str, password: str = "", username: str = ""):
        self.base = base_url.rstrip("/")
        self.headers = {"Content-Type": "application/json"}
        if password:
            token = base64.b64encode(f"{username}:{password}".encode()).decode()
            self.headers["Authorization"] = f"Basic {token}"

    def _request(self, method: str, path: str, body: Any | None = None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=self.headers)
        return urllib.request.urlopen(req, timeout=600)

    def _json(self, method: str, path: str, body: Any | None = None) -> Any:
        with self._request(method, path, body) as res:
            return json.loads(res.read())

    def list_conversations(self, limit: int = 50) -> list[dict[str, Any]]:
        return self._json("GET", "/api/conversations")[:limit]

    def new_conversation(self, mode: str) -> int:
        return self._json("POST", "/api/conversations", {"mode": mode})["id"]

    def memories(self) -> list[dict[str, Any]]:
        return self._json("GET", "/api/memories")

    def goals(self) -> list[dict[str, Any]]:
        return self._json("GET", "/api/goals?status=all")

    def chat(self, conv_id: int, text: str, mode: str | None = None) -> Iterator[dict[str, Any]]:
        try:
            res = self._request("POST", f"/api/conversations/{conv_id}/chat", {"message": text, "mode": mode})
        except urllib.error.HTTPError as e:
            yield {"type": "error", "text": f"Server said {e.code}: {e.reason}"}
            return
        except urllib.error.URLError as e:
            yield {"type": "error", "text": f"Couldn't reach the Jarvis server: {e.reason}"}
            return
        with res:
            for raw in res:
                line = raw.decode("utf-8").strip()
                if line.startswith("data: "):
                    yield json.loads(line[6:])
