#!/usr/bin/env python3
"""Read-only inventory of local AI-chat stores.

Prints table names, row counts, and columns for the databases we can reach
locally. Nothing is modified; every connection is opened with mode=ro.

Usage:
  python inventory.py
  python inventory.py --json-out ../../../data/inventory.json
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from pathlib import Path

HOME = Path(os.environ.get("USERPROFILE") or Path.home())
LOCALAPPDATA = Path(os.environ.get("LOCALAPPDATA") or (HOME / "AppData" / "Local"))
APPDATA = Path(os.environ.get("APPDATA") or (HOME / "AppData" / "Roaming"))

SOURCES = {
    "opencode": HOME / ".local" / "share" / "opencode" / "opencode.db",
    "hermes": LOCALAPPDATA / "hermes" / "state.db",
    "hermes_comms": LOCALAPPDATA / "hermes" / "comms_tracker.db",
    "hermes_kanban": LOCALAPPDATA / "hermes" / "kanban.db",
}

INTERESTING = ("session", "message", "part", "conversation", "thread", "turn", "chat")


def open_ro(path: Path) -> sqlite3.Connection:
    uri = f"file:{path.as_posix()}?mode=ro"
    return sqlite3.connect(uri, uri=True, timeout=5)


def describe(db: Path) -> dict:
    info: dict = {"path": str(db), "exists": db.exists(), "bytes": None, "tables": {}}
    if not db.exists():
        return info
    info["bytes"] = db.stat().st_size
    con = open_ro(db)
    try:
        names = [
            row[0]
            for row in con.execute(
                "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
            )
        ]
        for name in names:
            try:
                count = con.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0]
            except sqlite3.DatabaseError:
                count = None
            cols = [
                {"name": c[1], "type": c[2], "pk": bool(c[5])}
                for c in con.execute(f'PRAGMA table_info("{name}")')
            ]
            info["tables"][name] = {"rows": count, "columns": cols}
    finally:
        con.close()
    return info


def summarize(report: dict) -> list[str]:
    lines = []
    for source, info in report.items():
        if not info["exists"]:
            lines.append(f"{source}: MISSING ({info['path']})")
            continue
        size_mb = (info["bytes"] or 0) / (1024 * 1024)
        lines.append(f"{source}: {size_mb:.1f} MB ({info['path']})")
        for table, meta in info["tables"].items():
            if any(key in table.lower() for key in INTERESTING):
                lines.append(f"  {table}: {meta['rows']} rows")
    return lines


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--json-out", type=Path, default=None)
    args = parser.parse_args()

    report = {name: describe(path) for name, path in SOURCES.items()}
    text = "\n".join(summarize(report))
    print(text)

    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"\nWrote {args.json_out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
