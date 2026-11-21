#!/usr/bin/env python3
"""Export Hermes Agent sessions to normalized JSONL (one conversation per line).

Hermes stores canonical history in state.db (SQLite, WAL). `active = 1` selects
the live generation; archived/protected rows are skipped by default because the
same content can legitimately appear in both generations.

Usage:
  python export_hermes.py --out ../../../data/normalized/hermes.jsonl
  python export_hermes.py --include-inactive --include-tools --limit 50
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_DB = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local")) / "hermes" / "state.db"


def iso(value) -> str | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        seconds = value / 1000 if value > 10_000_000_000 else value
        return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat()
    return str(value)


def as_json(value):
    if value is None:
        return None
    if isinstance(value, (dict, list)):
        return value
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return None


def export(
    db: Path,
    out_path: Path,
    limit: int | None,
    include_inactive: bool,
    include_tools: bool,
    include_reasoning: bool,
) -> tuple[int, int]:
    con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True, timeout=30)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA query_only=ON")

    sessions = con.execute(
        """
        SELECT id, source, title, model, started_at, ended_at, created_at,
               message_count, cwd, display_name, profile_name
        FROM sessions
        ORDER BY COALESCE(started_at, created_at)
        """
    ).fetchall()
    if limit:
        sessions = sessions[-limit:]

    out_path.parent.mkdir(parents=True, exist_ok=True)
    conversations = 0
    messages_out = 0

    with out_path.open("w", encoding="utf-8") as fh:
        for sess in sessions:
            where = "session_id = ?"
            params: list = [sess["id"]]
            if not include_inactive:
                where += " AND COALESCE(active, 1) = 1"
            rows = con.execute(
                f"SELECT id, role, content, tool_name, tool_calls, reasoning_content, timestamp "
                f"FROM messages WHERE {where} ORDER BY timestamp, id",
                params,
            ).fetchall()
            if not rows:
                continue

            messages = []
            for row in rows:
                role = row["role"] or "unknown"
                if role == "session_meta":
                    continue
                if role == "tool" and not include_tools:
                    continue
                body = (row["content"] or "").strip()
                if include_reasoning and not body and row["reasoning_content"]:
                    body = row["reasoning_content"].strip()
                if not body:
                    continue
                messages.append(
                    {
                        "message_id": row["id"],
                        "role": role,
                        "content": body,
                        "created_at": iso(row["timestamp"]),
                        "metadata": {
                            "tool_name": row["tool_name"],
                            "tool_calls": as_json(row["tool_calls"]),
                        },
                    }
                )

            if not messages:
                continue

            record = {
                "source": "hermes",
                "account": "local",
                "conversation_id": sess["id"],
                "title": sess["title"] or sess["display_name"],
                "created_at": iso(sess["started_at"] or sess["created_at"]),
                "updated_at": iso(sess["ended_at"]),
                "metadata": {
                    "origin": sess["source"],
                    "model": sess["model"],
                    "cwd": sess["cwd"],
                    "profile": sess["profile_name"],
                    "message_count": sess["message_count"],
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
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--include-inactive", action="store_true")
    parser.add_argument("--include-tools", action="store_true")
    parser.add_argument("--include-reasoning", action="store_true")
    args = parser.parse_args()

    if not args.db.exists():
        print(f"Hermes database not found: {args.db}", file=sys.stderr)
        return 1

    conversations, messages = export(
        args.db,
        args.out,
        args.limit,
        args.include_inactive,
        args.include_tools,
        args.include_reasoning,
    )
    print(f"Wrote {conversations} conversations / {messages} messages to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
