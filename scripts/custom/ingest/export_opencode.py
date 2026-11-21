#!/usr/bin/env python3
"""Export OpenCode sessions to normalized JSONL (one conversation per line).

Reads the local SQLite store read-only. OpenCode keeps message and part
payloads as JSON in the `data` column, so this script parses them and joins
text parts into a single message body.

Usage:
  python export_opencode.py --out ../../../data/normalized/opencode.jsonl
  python export_opencode.py --limit 20 --include-tools
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_DB = Path(os.environ.get("USERPROFILE") or Path.home()) / ".local" / "share" / "opencode" / "opencode.db"


def iso(value) -> str | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(value / 1000, tz=timezone.utc).isoformat()
    text = str(value)
    return text


def as_json(value):
    if value is None:
        return {}
    if isinstance(value, (dict, list)):
        return value
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return {}


def flatten_text(value) -> str:
    """Best-effort text extraction from a tool/part payload."""
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, (int, float, bool)):
        return str(value)
    if isinstance(value, list):
        return "\n".join(filter(None, (flatten_text(v) for v in value)))
    if isinstance(value, dict):
        for key in ("text", "output", "result", "content", "message", "error", "stdout", "stderr"):
            if key in value:
                return flatten_text(value[key])
        return ""
    return ""


def part_text(part: dict, include_reasoning: bool, include_tools: bool) -> str:
    kind = part.get("type")
    if kind == "text":
        return str(part.get("text") or "")
    if kind == "reasoning" and include_reasoning:
        return str(part.get("text") or "")
    if kind == "tool" and include_tools:
        name = part.get("tool") or part.get("name") or "tool"
        body = flatten_text(part.get("state") or part.get("input") or part.get("output"))
        return f"[tool: {name}]\n{body}".strip()
    return ""


def export(db: Path, out_path: Path, limit: int | None, include_reasoning: bool, include_tools: bool) -> tuple[int, int]:
    con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True, timeout=30)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA query_only=ON")

    query = """
        SELECT id, title, directory, agent, model, cost, tokens_input, tokens_output,
               time_created, time_updated
        FROM session
        ORDER BY time_created
    """
    sessions = con.execute(query).fetchall()
    if limit:
        sessions = sessions[-limit:]

    out_path.parent.mkdir(parents=True, exist_ok=True)
    conversations = 0
    messages_out = 0

    with out_path.open("w", encoding="utf-8") as fh:
        for sess in sessions:
            sid = sess["id"]
            msg_rows = con.execute(
                "SELECT id, data, time_created FROM message WHERE session_id = ? ORDER BY time_created, id",
                (sid,),
            ).fetchall()
            if not msg_rows:
                continue

            parts: dict[str, list[dict]] = {}
            for row in con.execute(
                "SELECT id, message_id, data, time_created FROM part WHERE session_id = ? ORDER BY time_created, id",
                (sid,),
            ):
                parts.setdefault(row["message_id"], []).append(as_json(row["data"]))

            messages = []
            for msg in msg_rows:
                data = as_json(msg["data"])
                role = data.get("role") or "unknown"
                if role == "session_meta":
                    continue
                body = "\n\n".join(
                    filter(None, (part_text(p, include_reasoning, include_tools) for p in parts.get(msg["id"], [])))
                ).strip()
                if not body:
                    continue
                messages.append(
                    {
                        "message_id": msg["id"],
                        "role": role,
                        "content": body,
                        "created_at": iso(msg["time_created"]),
                        "metadata": {
                            "agent": data.get("agent"),
                            "model": data.get("model"),
                            "tokens": data.get("tokens"),
                        },
                    }
                )

            if not messages:
                continue

            record = {
                "source": "opencode",
                "account": "local",
                "conversation_id": sid,
                "title": sess["title"],
                "created_at": iso(sess["time_created"]),
                "updated_at": iso(sess["time_updated"]),
                "metadata": {
                    "directory": sess["directory"],
                    "agent": sess["agent"],
                    "model": sess["model"],
                    "cost": sess["cost"],
                    "tokens_input": sess["tokens_input"],
                    "tokens_output": sess["tokens_output"],
                },
                "messages": messages,
            }
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")
            conversations += 1
            messages_out += len(messages)

    con.close()
    return conversations, messages_out


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--limit", type=int, default=None, help="Export only the N most recent sessions")
    parser.add_argument("--include-reasoning", action="store_true")
    parser.add_argument("--include-tools", action="store_true")
    args = parser.parse_args()

    if not args.db.exists():
        print(f"OpenCode database not found: {args.db}", file=sys.stderr)
        return 1

    conversations, messages = export(
        args.db, args.out, args.limit, args.include_reasoning, args.include_tools
    )
    print(f"Wrote {conversations} conversations / {messages} messages to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
