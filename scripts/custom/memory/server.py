#!/usr/bin/env python3
"""HTTP front for the memory router: Hindsight-compatible banks plus OpenAI embeddings."""
from __future__ import annotations

import json
import os
import re
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from router import Router, classify

ROUTER = Router()
TOKEN = os.environ.get("MEMORY_ROUTER_TOKEN", "").strip()
BANK_RE = re.compile(r"^/v1/default/banks/([^/]+)(?:/(.*))?$")


def auth_ok(handler: BaseHTTPRequestHandler) -> bool:
    if not TOKEN:
        return True
    header = handler.headers.get("Authorization", "")
    return header == f"Bearer {TOKEN}"


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        if os.environ.get("MEMORY_ROUTER_QUIET") != "1":
            super().log_message(fmt, *args)

    def send_json(self, status: int, payload) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        if not length:
            return {}
        try:
            return json.loads(self.rfile.read(length))
        except json.JSONDecodeError:
            return {}

    def do_GET(self) -> None:
        if not auth_ok(self):
            return self.send_json(401, {"error": "unauthorized"})
        parsed = urlparse(self.path)
        if parsed.path == "/healthz":
            return self.send_json(200, {
                "status": "ok",
                "chunks": ROUTER.store.count(),
                "banks": ROUTER.store.banks(),
                "embedders": [{"name": e.name, "model": e.model, "dim": e.dim, "local": e.local}
                              for e in ROUTER.chain],
            })
        if parsed.path == "/v1/default/banks":
            return self.send_json(200, {"banks": [{"bank_id": b} for b in ROUTER.store.banks()]})
        match = BANK_RE.match(parsed.path)
        if match:
            bank, rest = match.group(1), match.group(2) or ""
            if rest == "config":
                if ROUTER.store.bank_exists(bank):
                    return self.send_json(200, {"bank_id": bank, "config": {}})
                return self.send_json(404, {"error": "bank not found"})
            if rest == "documents":
                params = parse_qs(parsed.query)
                tags = [t for t in (params.get("tags", [""])[0] or "").split(",") if t]
                limit = int(params.get("limit", ["100"])[0])
                return self.send_json(200, {
                    "items": [{"id": d} for d in ROUTER.store.documents(bank, tags, limit)]
                })
        return self.send_json(404, {"error": "not found"})

    def do_DELETE(self) -> None:
        if not auth_ok(self):
            return self.send_json(401, {"error": "unauthorized"})
        match = BANK_RE.match(urlparse(self.path).path)
        if match and (match.group(2) or "").startswith("documents/"):
            bank = match.group(1)
            document_id = (match.group(2) or "").split("/", 1)[1]
            removed = ROUTER.store.delete_document(bank, document_id)
            return self.send_json(200, {"deleted": removed, "document_id": document_id})
        return self.send_json(404, {"error": "not found"})

    def do_POST(self) -> None:
        if not auth_ok(self):
            return self.send_json(401, {"error": "unauthorized"})
        parsed = urlparse(self.path)
        body = self.read_json()
        if parsed.path == "/v1/embeddings":
            inputs = body.get("input")
            texts = [inputs] if isinstance(inputs, str) else list(inputs or [])
            if not texts:
                return self.send_json(400, {"error": "input required"})
            sensitive = any(classify(t)[0] for t in texts)
            embedder = ROUTER.embedder(sensitive)
            vectors = embedder.embed(texts)
            return self.send_json(200, {
                "object": "list",
                "model": embedder.model,
                "data": [{"object": "embedding", "index": i, "embedding": v}
                         for i, v in enumerate(vectors)],
            })
        match = BANK_RE.match(parsed.path)
        if not match:
            return self.send_json(404, {"error": "not found"})
        bank, rest = match.group(1), match.group(2) or ""
        if rest == "memories":
            items = body.get("items") if isinstance(body, dict) else None
            if items is None:
                items = [body] if body.get("content") else []
            operation_id = body.get("operation_id") or f"op_{uuid.uuid4().hex[:16]}"
            added = ROUTER.add_texts(bank, items, operation_id)
            return self.send_json(200, {"operation_id": operation_id, "status": "completed", "added": added})
        if rest == "memories/recall":
            query = body.get("query") or body.get("q") or ""
            limit = int(body.get("limit") or body.get("max_tokens") or 8)
            rows = ROUTER.recall(bank, query, max(1, min(limit, 50)))
            return self.send_json(200, {
                "results": [{
                    "text": r["text"],
                    "mentioned_at": r["ts"],
                    "document_id": r["document_id"],
                    "metadata": {"source": r["source"], "title": r["title"]},
                    "scores": {"final": r["score"]},
                } for r in rows]
            })
        if rest == "reflect":
            query = body.get("query") or body.get("q") or ""
            rows = ROUTER.recall(bank, query, 8)
            text = "\n\n".join(r["text"] for r in rows) if rows else "No relevant memories."
            return self.send_json(200, {"text": text, "based_on": len(rows)})
        if rest.startswith("operations/"):
            return self.send_json(200, {"status": "completed", "operation_id": rest.split("/", 1)[1]})
        return self.send_json(404, {"error": "not found"})


def main() -> None:
    host = os.environ.get("MEMORY_ROUTER_HOST", "127.0.0.1")
    port = int(os.environ.get("MEMORY_ROUTER_PORT", "8877"))
    server = ThreadingHTTPServer((host, port), Handler)
    print(f"memory-router listening on http://{host}:{port} chunks={ROUTER.store.count()}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        ROUTER.store.save()


if __name__ == "__main__":
    main()
