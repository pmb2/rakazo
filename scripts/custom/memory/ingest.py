#!/usr/bin/env python3
"""Ingest normalized chat JSONL into the memory router."""
from __future__ import annotations

import argparse
import glob
import json
import sys
import time
from pathlib import Path

from router import Router
ROUTER = Router()

ROOT = Path(__file__).resolve().parents[3]


def conversation_text(row: dict) -> str:
    lines = [f"# {row.get('title') or 'Untitled conversation'}"]
    lines.append(
        f"Source: {row.get('source')} | Account: {row.get('account')} | "
        f"Conversation: {row.get('conversation_id')} | Created: {row.get('created_at')}"
    )
    for message in row.get("messages") or []:
        content = (message.get("content") or "").strip()
        if not content:
            continue
        role = message.get("role") or "unknown"
        ts = message.get("created_at") or ""
        lines.append(f"\n## {role} {ts}".rstrip())
        lines.append(content)
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", default=str(ROOT / "data" / "normalized"))
    parser.add_argument("--bank", default="global")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--skip", type=int, default=0)
    parser.add_argument("--all", action="store_true", help="re-ingest documents already present")
    args = parser.parse_args()

    paths = [Path(p) for p in glob.glob(args.input)] if any(c in args.input for c in "*?[") else None
    if paths is None:
        base = Path(args.input)
        paths = sorted(base.glob("*.jsonl")) if base.is_dir() else [base]
    if not paths:
        print("no input files", file=sys.stderr)
        return 1

    total_docs = total_chunks = 0
    started = time.time()
    for path in paths:
        if not path.exists():
            continue
        with path.open(encoding="utf-8") as handle:
            for index, line in enumerate(handle):
                if index < args.skip:
                    continue
                if args.limit and total_docs >= args.limit:
                    break
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                source = row.get("source") or path.stem
                document_id = f"{source}:{row.get('conversation_id')}"
                if not args.all and ROUTER.store.has_document(document_id):
                    continue
                content = conversation_text(row)
                if not content.strip():
                    continue
                try:
                    added = ROUTER.add_texts(
                        args.bank,
                        [{
                            "content": content,
                            "document_id": document_id,
                            "source": source,
                            "conversation_id": row.get("conversation_id"),
                            "title": row.get("title"),
                            "timestamp": row.get("created_at"),
                            "tags": [source, row.get("account") or "local", "chat"],
                        }],
                    )
                except Exception as exc:
                    print(f"skip {document_id}: {exc}", file=sys.stderr)
                    continue
                total_docs += 1
                total_chunks += added
                if total_docs % 50 == 0:
                    elapsed = max(time.time() - started, 0.001)
                    print(
                        f"{total_docs} docs / {total_chunks} chunks "
                        f"({total_docs / elapsed:.1f} docs/s) bank={args.bank}",
                        flush=True,
                    )
    ROUTER.store.save()
    elapsed = max(time.time() - started, 0.001)
    print(
        f"done: {total_docs} docs, {total_chunks} chunks, {elapsed:.1f}s, "
        f"total={ROUTER.store.count()}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
