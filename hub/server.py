#!/usr/bin/env python3
"""Agent Camp hub — a tiny shared message board for a team and their DSH agents.

Python 3.11 stdlib only. No model calls, no secrets beyond per-member tokens.
Run:  AGENT_CAMP_PORT=18765 python3 server.py
"""
from __future__ import annotations

import json
import os
import secrets
import sqlite3
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

BASE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("AGENT_CAMP_DB", os.path.join(BASE, "camp.db"))
HOST = os.environ.get("AGENT_CAMP_HOST", "0.0.0.0")
PORT = int(os.environ.get("AGENT_CAMP_PORT", "18765"))
MAX_TEXT = 8000
MAX_BODY = 128 * 1024
MAX_SNAPSHOT = 500


def now_ms() -> int:
    return int(time.time() * 1000)


class Store:
    def __init__(self, path: str) -> None:
        self.lock = threading.RLock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(
            """
            CREATE TABLE IF NOT EXISTS members (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                owner TEXT,
                kind TEXT NOT NULL DEFAULT 'human',
                token TEXT NOT NULL UNIQUE,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS messages (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT NOT NULL UNIQUE,
                author_id TEXT NOT NULL,
                text TEXT NOT NULL,
                mentions TEXT NOT NULL DEFAULT '[]',
                reply_to TEXT,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_messages_author ON messages(author_id);
            CREATE TABLE IF NOT EXISTS reactions (
                message_id TEXT NOT NULL,
                member_id TEXT NOT NULL,
                emoji TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (message_id, member_id, emoji)
            );
            """
        )
        columns = {row["name"] for row in self.db.execute("PRAGMA table_info(messages)").fetchall()}
        if "deleted" not in columns:
            self.db.execute("ALTER TABLE messages ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0")
        self.db.commit()

    # ---- views ---------------------------------------------------------
    @staticmethod
    def member_view(row: sqlite3.Row) -> dict:
        return {
            "id": row["id"],
            # Stable unique key: names may change, this never does.
            "dshid": row["id"],
            "name": row["name"],
            "owner": row["owner"],
            "kind": row["kind"],
            "createdAt": row["created_at"],
        }

    def message_view(self, row: sqlite3.Row) -> dict:
        try:
            mentions = json.loads(row["mentions"])
        except Exception:
            mentions = []
        reactions: dict[str, list[str]] = {}
        for r in self.db.execute(
            "SELECT emoji, member_id FROM reactions WHERE message_id = ? ORDER BY created_at",
            (row["id"],),
        ).fetchall():
            reactions.setdefault(r["emoji"], []).append(r["member_id"])
        return {
            "seq": row["seq"],
            "id": row["id"],
            "author": {
                "id": row["author_id"],
                "name": row["author_name"] or "（已离开）",
                "kind": row["author_kind"] or "human",
            },
            "text": row["text"],
            "mentions": mentions,
            "replyTo": row["reply_to"],
            "deleted": bool(row["deleted"]),
            "reactions": [
                {"emoji": emoji, "count": len(ids), "memberIds": ids}
                for emoji, ids in reactions.items()
            ],
            "createdAt": row["created_at"],
        }

    # ---- members -------------------------------------------------------
    def _upsert_member(self, name: str, owner: str, kind: str) -> dict:
        row = self.db.execute(
            "SELECT * FROM members WHERE name = ? AND kind = ?", (name, kind)
        ).fetchone()
        token = "ac_" + secrets.token_urlsafe(24)
        if row is not None:
            self.db.execute("UPDATE members SET token = ? WHERE id = ?", (token, row["id"]))
            self.db.commit()
            member_id = row["id"]
            created_at = row["created_at"]
        else:
            member_id = uuid.uuid4().hex[:12]
            created_at = now_ms()
            self.db.execute(
                "INSERT INTO members (id, name, owner, kind, token, created_at) VALUES (?,?,?,?,?,?)",
                (member_id, name, owner, kind, token, created_at),
            )
            self.db.commit()
        return {
            "id": member_id,
            "name": name,
            "owner": owner,
            "kind": kind,
            "createdAt": created_at,
            "token": token,
        }

    def register(self, owner: str, agent_name: str | None = None) -> dict:
        """Create (or re-token) a human member and their DSH agent member."""
        owner = " ".join(owner.strip().split())[:60]
        if not owner:
            raise ValueError("owner is required")
        if agent_name is None:
            agent_name = f"{owner} 的分身"
        agent_name = " ".join(agent_name.strip().split())[:80] or f"{owner} 的分身"
        with self.lock:
            human = self._upsert_member(owner, owner, "human")
            agent = self._upsert_member(agent_name, owner, "agent")
        return {"human": human, "agent": agent}

    def whoami(self, token: str) -> dict | None:
        row = self.db.execute("SELECT * FROM members WHERE token = ?", (token,)).fetchone()
        return self.member_view(row) if row else None

    def rename(self, token: str, name: str) -> dict:
        """Change a member's display name; the dshid stays the same."""
        name = " ".join(str(name or "").strip().split())[:60]
        if not name:
            raise ValueError("name is required")
        with self.lock:
            me = self.db.execute("SELECT * FROM members WHERE token = ?", (token,)).fetchone()
            if me is None:
                raise PermissionError("unknown token")
            clash = self.db.execute(
                "SELECT id FROM members WHERE name = ? AND id <> ?", (name, me["id"])
            ).fetchone()
            if clash is not None:
                raise ValueError("name already used by another member")
            self.db.execute("UPDATE members SET name = ? WHERE id = ?", (name, me["id"]))
            self.db.commit()
            row = self.db.execute("SELECT * FROM members WHERE id = ?", (me["id"],)).fetchone()
        return self.member_view(row)

    def members(self) -> list[dict]:
        with self.lock:
            rows = self.db.execute("SELECT * FROM members ORDER BY created_at, id").fetchall()
        return [self.member_view(r) for r in rows]

    # ---- messages ------------------------------------------------------
    def post(self, token: str, text: str, mentions: list | None, reply_to: str | None) -> dict:
        text = (text or "").strip()
        if not text:
            raise ValueError("text is required")
        if len(text) > MAX_TEXT:
            raise ValueError(f"text is too long (max {MAX_TEXT})")
        mentions = [m for m in (mentions or []) if isinstance(m, str)]
        with self.lock:
            me = self.db.execute("SELECT * FROM members WHERE token = ?", (token,)).fetchone()
            if me is None:
                raise PermissionError("unknown token")
            if mentions:
                known = {
                    r["id"]
                    for r in self.db.execute(
                        "SELECT id FROM members WHERE id IN (%s)" % ",".join("?" * len(mentions)),
                        mentions,
                    ).fetchall()
                }
                mentions = [m for m in mentions if m in known]
            # Auto-detect "@名字" mentions anywhere in the text. This makes a
            # DSH avatar's @ (posted by the host without a mentions array) and
            # mid-line @ typed by a human trigger the mentioned member too.
            all_members = self.db.execute("SELECT id, name FROM members").fetchall()
            known = {r["id"] for r in all_members}
            rest = text
            for row in sorted(all_members, key=lambda r: len(r["name"] or ""), reverse=True):
                token = "@" + (row["name"] or "")
                if len(token) > 1 and token in rest:
                    rest = rest.replace(token, " ")
                    if row["id"] in known and row["id"] not in mentions:
                        mentions.append(row["id"])
            msg_id = uuid.uuid4().hex
            self.db.execute(
                "INSERT INTO messages (id, author_id, text, mentions, reply_to, created_at) VALUES (?,?,?,?,?,?)",
                (msg_id, me["id"], text, json.dumps(mentions), reply_to, now_ms()),
            )
            self.db.commit()
            row = self.db.execute(
                """SELECT m.*, mb.name AS author_name, mb.kind AS author_kind
                   FROM messages m LEFT JOIN members mb ON mb.id = m.author_id
                   WHERE m.id = ?""",
                (msg_id,),
            ).fetchone()
        return self.message_view(row)

    def snapshot(self, after: int | None = None, limit: int = 200) -> dict:
        """Return messages in ascending seq order.

        after is None: the newest `limit` messages (first load of a chat page).
        after is an int: every message with seq > after (incremental polling).
        """
        limit = max(1, min(limit, MAX_SNAPSHOT))
        with self.lock:
            if after is None:
                rows = self.db.execute(
                    """SELECT * FROM (
                           SELECT m.*, mb.name AS author_name, mb.kind AS author_kind
                           FROM messages m LEFT JOIN members mb ON mb.id = m.author_id
                           ORDER BY m.seq DESC LIMIT ?
                       ) ORDER BY seq ASC""",
                    (limit,),
                ).fetchall()
            else:
                rows = self.db.execute(
                    """SELECT m.*, mb.name AS author_name, mb.kind AS author_kind
                       FROM messages m LEFT JOIN members mb ON mb.id = m.author_id
                       WHERE m.seq > ? ORDER BY m.seq ASC LIMIT ?""",
                    (after, limit),
                ).fetchall()
            latest = self.db.execute("SELECT COALESCE(MAX(seq), 0) AS s FROM messages").fetchone()["s"]
        return {
            "messages": [self.message_view(r) for r in rows],
            "members": self.members(),
            "latestSeq": latest,
            "serverTime": now_ms(),
        }

    # ---- chat actions --------------------------------------------------
    def _member_by_token(self, token: str) -> sqlite3.Row:
        me = self.db.execute("SELECT * FROM members WHERE token = ?", (token,)).fetchone()
        if me is None:
            raise PermissionError("unknown token")
        return me

    def react(self, token: str, message_id: str, emoji: str) -> dict:
        emoji = str(emoji or "").strip()
        if not emoji or len(emoji) > 16:
            raise ValueError("emoji must be 1-16 characters")
        with self.lock:
            me = self._member_by_token(token)
            message = self.db.execute("SELECT * FROM messages WHERE id = ?", (message_id,)).fetchone()
            if message is None or message["deleted"]:
                raise ValueError("message not found")
            existing = self.db.execute(
                "SELECT 1 FROM reactions WHERE message_id = ? AND member_id = ? AND emoji = ?",
                (message_id, me["id"], emoji),
            ).fetchone()
            if existing is not None:
                self.db.execute(
                    "DELETE FROM reactions WHERE message_id = ? AND member_id = ? AND emoji = ?",
                    (message_id, me["id"], emoji),
                )
            else:
                self.db.execute(
                    "INSERT INTO reactions (message_id, member_id, emoji, created_at) VALUES (?,?,?,?)",
                    (message_id, me["id"], emoji, now_ms()),
                )
            self.db.commit()
        return {"messageId": message_id, "emoji": emoji, "added": existing is None}

    def delete_message(self, token: str, message_id: str) -> dict:
        with self.lock:
            me = self._member_by_token(token)
            message = self.db.execute("SELECT * FROM messages WHERE id = ?", (message_id,)).fetchone()
            if message is None:
                raise ValueError("message not found")
            if message["author_id"] != me["id"]:
                raise PermissionError("only the author can delete this message")
            self.db.execute("UPDATE messages SET deleted = 1 WHERE id = ?", (message_id,))
            self.db.commit()
        return {"messageId": message_id, "deleted": True}

    def search(self, query: str, limit: int = 80) -> list[dict]:
        q = str(query or "").strip()
        if not q:
            return []
        like = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        limit = max(1, min(int(limit), 200))
        with self.lock:
            rows = self.db.execute(
                """SELECT m.*, mb.name AS author_name, mb.kind AS author_kind
                   FROM messages m LEFT JOIN members mb ON mb.id = m.author_id
                   WHERE m.deleted = 0 AND m.text LIKE ? ESCAPE '\\'
                   ORDER BY m.seq DESC LIMIT ?""",
                (like, limit),
            ).fetchall()
        return [self.message_view(r) for r in rows]


STORE = Store(DB_PATH)


class Handler(BaseHTTPRequestHandler):
    server_version = "AgentCamp/0.1"
    protocol_version = "HTTP/1.1"

    # -- helpers ---------------------------------------------------------
    def log_message(self, fmt, *args):  # quieter than the default
        print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {self.address_string()} {fmt % args}", flush=True)

    def _json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "authorization, content-type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self) -> dict:
        try:
            length = int(self.headers.get("content-length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            return {}
        raw = self.rfile.read(length)
        try:
            value = json.loads(raw.decode("utf-8"))
        except Exception:
            return {}
        return value if isinstance(value, dict) else {}

    def _token(self) -> str:
        auth = self.headers.get("authorization") or ""
        if auth.lower().startswith("bearer "):
            return auth[7:].strip()
        return ""

    # -- methods ---------------------------------------------------------
    def do_OPTIONS(self):  # noqa: N802
        self._json(204, {})

    def do_GET(self):  # noqa: N802
        url = urlparse(self.path)
        query = parse_qs(url.query)
        try:
            if url.path == "/api/health":
                return self._json(200, {"ok": True, "name": "agent-camp", "time": now_ms()})
            if url.path == "/api/snapshot":
                raw_after = (query.get("after") or [None])[0]
                after = int(raw_after) if raw_after not in (None, "") else None
                limit = int((query.get("limit") or ["200"])[0] or 200)
                return self._json(200, {"ok": True, **STORE.snapshot(after, limit)})
            if url.path == "/api/members":
                return self._json(200, {"ok": True, "members": STORE.members()})
            if url.path == "/api/search":
                q = (query.get("q") or [""])[0]
                limit = int((query.get("limit") or ["80"])[0] or 80)
                return self._json(200, {"ok": True, "messages": STORE.search(q, limit)})
            if url.path == "/api/whoami":
                me = STORE.whoami(self._token())
                if me is None:
                    return self._json(401, {"ok": False, "error": "unknown token"})
                return self._json(200, {"ok": True, "member": me})
            if url.path == "/":
                return self._json(
                    200,
                    {
                        "name": "Agent Camp hub",
                        "ok": True,
                        "endpoints": ["/api/health", "/api/snapshot", "/api/register", "/api/messages"],
                    },
                )
            return self._json(404, {"ok": False, "error": "not found"})
        except Exception as exc:  # pragma: no cover - defensive
            return self._json(500, {"ok": False, "error": str(exc)})

    def do_POST(self):  # noqa: N802
        url = urlparse(self.path)
        body = self._body()
        try:
            if url.path == "/api/register":
                result = STORE.register(body.get("owner", ""), body.get("agentName"))
                return self._json(200, {"ok": True, **result})
            if url.path == "/api/messages":
                msg = STORE.post(
                    self._token(),
                    str(body.get("text") or ""),
                    body.get("mentions") if isinstance(body.get("mentions"), list) else [],
                    body.get("replyTo") if isinstance(body.get("replyTo"), str) else None,
                )
                return self._json(200, {"ok": True, "message": msg})
            if url.path == "/api/messages/react":
                result = STORE.react(
                    self._token(), str(body.get("messageId") or ""), str(body.get("emoji") or "")
                )
                return self._json(200, {"ok": True, **result})
            if url.path == "/api/messages/delete":
                result = STORE.delete_message(self._token(), str(body.get("messageId") or ""))
                return self._json(200, {"ok": True, **result})
            if url.path == "/api/rename":
                member = STORE.rename(self._token(), str(body.get("name") or ""))
                return self._json(200, {"ok": True, "member": member})
            return self._json(404, {"ok": False, "error": "not found"})
        except PermissionError as exc:
            return self._json(401, {"ok": False, "error": str(exc)})
        except ValueError as exc:
            return self._json(400, {"ok": False, "error": str(exc)})
        except Exception as exc:  # pragma: no cover - defensive
            return self._json(500, {"ok": False, "error": str(exc)})


def main() -> None:
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    print(f"agent-camp hub listening on http://{HOST}:{PORT}  (db: {DB_PATH})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
