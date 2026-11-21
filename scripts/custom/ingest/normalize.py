#!/usr/bin/env python3
"""Normalize third-party chat exports into the unified conversation JSONL schema.

Supported inputs:
  chatgpt  conversations.json from Settings -> Data controls -> Export data
  claude   conversations.json from Settings -> Privacy -> Export data
  gemini   Takeout/My Activity/Gemini Apps/MyActivity.json (must be JSON, not HTML)
  discord  JSON produced by DiscordChatExporter (one channel/DM per file or dir)
  grok     prod-grok-backend.json from accounts.x.ai/data (best effort)

Output: one JSON object per conversation, matching the schema emitted by
export_opencode.py / export_hermes.py.

Usage:
  python normalize.py --source chatgpt --in conversations.json --out chatgpt.jsonl
  python normalize.py --source discord --in ./exports/discord --out discord.jsonl
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROLE_MAP = {
    "human": "user",
    "user": "user",
    "assistant": "assistant",
    "ai": "assistant",
    "model": "assistant",
    "system": "system",
    "tool": "tool",
}


def iso(value) -> str | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        seconds = value / 1000 if value > 10_000_000_000 else value
        return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat()
    return str(value)


def text_of(value) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(filter(None, (text_of(v) for v in value)))
    if isinstance(value, dict):
        for key in ("text", "content", "value", "parts"):
            if key in value:
                return text_of(value[key])
    return ""


def record(source: str, cid: str, title, created, updated, messages, metadata=None) -> dict:
    return {
        "source": source,
        "account": "unknown",
        "conversation_id": cid,
        "title": title,
        "created_at": iso(created),
        "updated_at": iso(updated),
        "metadata": metadata or {},
        "messages": messages,
    }


def msg(mid, role, content, created, metadata=None) -> dict:
    return {
        "message_id": str(mid),
        "role": ROLE_MAP.get((role or "").lower(), (role or "unknown")),
        "content": content.strip(),
        "created_at": iso(created),
        "metadata": metadata or {},
    }


def parse_chatgpt(payload) -> list[dict]:
    out = []
    for conv in payload:
        mapping = conv.get("mapping") or {}
        current = conv.get("current_node")
        chain = []
        seen = set()
        node_id = current
        while node_id and node_id in mapping and node_id not in seen:
            seen.add(node_id)
            chain.append(mapping[node_id])
            node_id = mapping[node_id].get("parent")
        if not chain:
            chain = sorted(
                mapping.values(),
                key=lambda n: ((n.get("message") or {}).get("create_time") or 0),
            )
        else:
            chain.reverse()

        messages = []
        for node in chain:
            message = node.get("message") or {}
            author = (message.get("author") or {}).get("role")
            body = text_of((message.get("content") or {}).get("parts"))
            if not body or author == "system":
                continue
            messages.append(
                msg(message.get("id"), author, body, message.get("create_time"), {"model": message.get("metadata", {}).get("model_slug")})
            )
        if messages:
            out.append(
                record(
                    "chatgpt",
                    conv.get("id") or conv.get("conversation_id"),
                    conv.get("title"),
                    conv.get("create_time"),
                    conv.get("update_time"),
                    messages,
                    {"default_model": conv.get("default_model_slug")},
                )
            )
    return out


def parse_claude(payload) -> list[dict]:
    out = []
    for conv in payload:
        messages = []
        for m in conv.get("chat_messages") or []:
            body = text_of(m.get("text")) or text_of(m.get("content"))
            if not body:
                continue
            messages.append(msg(m.get("uuid"), m.get("sender"), body, m.get("created_at")))
        if messages:
            out.append(
                record(
                    "claude",
                    conv.get("uuid"),
                    conv.get("name"),
                    conv.get("created_at"),
                    conv.get("updated_at"),
                    messages,
                )
            )
    return out


def parse_gemini(payload) -> list[dict]:
    groups: dict[str, list] = {}
    for item in payload:
        url = item.get("titleUrl") or ""
        cid = url.rstrip("/").split("/")[-1] if "/app/" in url else "gemini-unknown"
        groups.setdefault(cid, []).append(item)

    out = []
    for cid, items in groups.items():
        items.sort(key=lambda x: x.get("time") or "")
        messages = []
        for item in items:
            prompt = item.get("title") or ""
            reply = text_of(item.get("safeHtmlItem")) or text_of(item.get("html"))
            if prompt.startswith("Prompted "):
                prompt = prompt[len("Prompted ") :]
            if prompt:
                messages.append(msg(f"{cid}-{item.get('time')}-u", "user", prompt, item.get("time")))
            if reply:
                messages.append(msg(f"{cid}-{item.get('time')}-a", "assistant", reply, item.get("time")))
        if messages:
            out.append(record("gemini", cid, messages[0]["content"][:80], items[0].get("time"), items[-1].get("time"), messages))
    return out


def parse_discord_file(path: Path) -> list[dict]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    channel = payload.get("channel") or {}
    cid = channel.get("id") or path.stem
    messages = []
    for m in payload.get("messages") or []:
        body = (m.get("content") or "").strip()
        if not body:
            continue
        author = m.get("author") or {}
        messages.append(
            msg(
                m.get("id"),
                "user" if not author.get("isBot") else "assistant",
                body,
                m.get("timestamp"),
                {"author": author.get("nick") or author.get("name"), "is_bot": author.get("isBot")},
            )
        )
    if not messages:
        return []
    return [
        record(
            "discord",
            cid,
            channel.get("name") or path.stem,
            messages[0]["created_at"],
            messages[-1]["created_at"],
            messages,
            {"guild": (payload.get("guild") or {}).get("name")},
        )
    ]


def parse_grok(payload) -> list[dict]:
    """Best-effort: walk the archive for conversation-shaped objects."""
    out = []

    def looks_like_message(item) -> bool:
        return isinstance(item, dict) and ("content" in item or "text" in item) and ("role" in item or "sender" in item)

    def walk(node, depth=0):
        if depth > 8:
            return
        if isinstance(node, list):
            for item in node:
                walk(item, depth + 1)
            return
        if not isinstance(node, dict):
            return
        for key in ("conversations", "chats", "threads"):
            if isinstance(node.get(key), list):
                for i, conv in enumerate(node[key]):
                    if not isinstance(conv, dict):
                        continue
                    raw = conv.get("messages") or conv.get("turns") or []
                    messages = []
                    for j, m in enumerate(raw):
                        if not looks_like_message(m):
                            continue
                        body = text_of(m.get("content")) or text_of(m.get("text"))
                        if body:
                            messages.append(msg(m.get("id") or f"{i}-{j}", m.get("role") or m.get("sender"), body, m.get("created_at") or m.get("timestamp")))
                    if messages:
                        out.append(
                            record(
                                "grok",
                                conv.get("id") or conv.get("conversation_id") or f"grok-{len(out)}",
                                conv.get("title") or conv.get("name"),
                                conv.get("created_at"),
                                conv.get("updated_at"),
                                messages,
                            )
                        )
        for value in node.values():
            if isinstance(value, (dict, list)):
                walk(value, depth + 1)

    walk(payload)
    return out


def load_inputs(source: str, path: Path) -> list[dict]:
    if source == "discord":
        files = sorted(path.rglob("*.json")) if path.is_dir() else [path]
        records = []
        for file in files:
            try:
                records.extend(parse_discord_file(file))
            except (json.JSONDecodeError, UnicodeDecodeError):
                continue
        return records

    payload = json.loads(path.read_text(encoding="utf-8"))
    if source == "chatgpt":
        return parse_chatgpt(payload)
    if source == "claude":
        return parse_claude(payload)
    if source == "gemini":
        return parse_gemini(payload)
    if source == "grok":
        return parse_grok(payload)
    raise ValueError(f"unknown source: {source}")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True, choices=["chatgpt", "claude", "gemini", "discord", "grok"])
    parser.add_argument("--in", dest="input", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    records = load_inputs(args.source, args.input)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf-8") as fh:
        for rec in records:
            if not rec.get("conversation_id"):
                rec["conversation_id"] = "sha-" + hashlib.sha1(
                    json.dumps(rec, sort_keys=True).encode("utf-8")
                ).hexdigest()[:16]
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")

    total = sum(len(r["messages"]) for r in records)
    print(f"Wrote {len(records)} conversations / {total} messages to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
