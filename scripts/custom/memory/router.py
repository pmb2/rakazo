#!/usr/bin/env python3
"""Tiered memory router: cloud embeddings first, local Ollama last, private data stays local."""
from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

import numpy as np

try:
    import faiss
except ImportError:  # pragma: no cover
    faiss = None

ROOT = Path(__file__).resolve().parents[3]
DATA = Path(os.environ.get("MEMORY_INDEX_DIR", ROOT / "data" / "memory"))
DB_PATH = Path(os.environ.get("MEMORY_DB", DATA / "memory.db"))
CHUNK_CHARS = int(os.environ.get("MEMORY_CHUNK_CHARS", "1200"))
CHUNK_OVERLAP = int(os.environ.get("MEMORY_CHUNK_OVERLAP", "150"))

SECRET_PATTERNS = [
    r"\b(sk|pk|rk)-[A-Za-z0-9]{16,}\b",
    r"\bgh[pousr]_[A-Za-z0-9]{20,}\b",
    r"\bgithub_pat_[A-Za-z0-9_]{20,}\b",
    r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b",
    r"\bAKIA[0-9A-Z]{16}\b",
    r"-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----",
    r"\b\d{3}-\d{2}-\d{4}\b",
    r"\b(?:\d[ -]*?){13,19}\b",
    r"\b(?:password|passwd|secret|api[_ -]?key|token)\s*[:=]\s*\S{6,}",
    r"\b(?:seed|recovery)\s+phrase\b",
    r"\b(?:bank|routing|account)\s+(?:number|no\.?)\b",
    r"\b(?:social security|ssn|passport number|driver'?s license)\b",
    r"\b(?:diagnosis|prescription|medical record|therapy notes?)\b",
]
SENSITIVE_TERMS = re.compile(
    r"\b(confidential|private|do not share|internal only|privileged|attorney-client)\b",
    re.I,
)
SECRET_RE = [re.compile(p, re.I) for p in SECRET_PATTERNS]


def classify(text: str) -> tuple[bool, list[str]]:
    reasons = [p.pattern for p in SECRET_RE if p.search(text)]
    if SENSITIVE_TERMS.search(text):
        reasons.append("sensitive-term")
    return bool(reasons), reasons[:4]


def chunk_text(text: str, size: int = CHUNK_CHARS, overlap: int = CHUNK_OVERLAP) -> list[str]:
    text = text.strip()
    if not text:
        return []
    if len(text) <= size:
        return [text]
    out: list[str] = []
    start = 0
    while start < len(text):
        end = min(start + size, len(text))
        if end < len(text):
            cut = text.rfind("\n", start + size // 2, end)
            if cut > 0:
                end = cut
        out.append(text[start:end].strip())
        if end >= len(text):
            break
        start = max(end - overlap, start + 1)
    return [c for c in out if c]


@dataclass
class Embedder:
    name: str
    model: str
    dim: int
    local: bool

    def embed(self, texts: list[str]) -> list[list[float]]:
        raise NotImplementedError


class OllamaEmbedder(Embedder):
    def __init__(self) -> None:
        super().__init__(
            "ollama",
            os.environ.get("OLLAMA_EMBED_MODEL", "nomic-embed-text"),
            int(os.environ.get("OLLAMA_EMBED_DIM", "768")),
            True,
        )
        self.url = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11435").rstrip("/")

    def embed(self, texts: list[str]) -> list[list[float]]:
        body = json.dumps({"model": self.model, "input": texts}).encode()
        req = urllib.request.Request(
            f"{self.url}/api/embed",
            data=body,
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=120) as resp:
            payload = json.loads(resp.read())
        return payload["embeddings"]


class OpenAICompatEmbedder(Embedder):
    def __init__(self, name: str, model: str, dim: int, url: str, key: str) -> None:
        super().__init__(name, model, dim, False)
        self.url = url.rstrip("/")
        self.key = key

    def embed(self, texts: list[str]) -> list[list[float]]:
        body = json.dumps({"model": self.model, "input": texts}).encode()
        req = urllib.request.Request(
            f"{self.url}/embeddings",
            data=body,
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {self.key}"},
        )
        with urllib.request.urlopen(req, timeout=120) as resp:
            payload = json.loads(resp.read())
        return [row["embedding"] for row in payload["data"]]


class GeminiEmbedder(Embedder):
    def __init__(self, key: str) -> None:
        super().__init__("gemini", os.environ.get("GEMINI_EMBED_MODEL", "text-embedding-004"), 768, False)
        self.key = key

    def embed(self, texts: list[str]) -> list[list[float]]:
        model = self.model
        requests = [{"model": f"models/{model}", "content": {"parts": [{"text": t}]}} for t in texts]
        body = json.dumps({"requests": requests}).encode()
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"{model}:batchEmbedContents?key={self.key}"
        )
        req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=120) as resp:
            payload = json.loads(resp.read())
        return [row["values"] for row in payload["embeddings"]]


def build_embedders() -> list[Embedder]:
    chain: list[Embedder] = []
    for name in os.environ.get("MEMORY_EMBED_PRIORITY", "gemini,jina,openai,ollama").split(","):
        name = name.strip().lower()
        if name == "gemini" and os.environ.get("GEMINI_API_KEY"):
            chain.append(GeminiEmbedder(os.environ["GEMINI_API_KEY"]))
        elif name == "openai" and os.environ.get("OPENAI_API_KEY"):
            chain.append(
                OpenAICompatEmbedder(
                    "openai",
                    os.environ.get("OPENAI_EMBED_MODEL", "text-embedding-3-small"),
                    int(os.environ.get("OPENAI_EMBED_DIM", "1536")),
                    "https://api.openai.com/v1",
                    os.environ["OPENAI_API_KEY"],
                )
            )
        elif name == "jina" and os.environ.get("JINA_API_KEY"):
            chain.append(
                OpenAICompatEmbedder(
                    "jina",
                    os.environ.get("JINA_EMBED_MODEL", "jina-embeddings-v3"),
                    int(os.environ.get("JINA_EMBED_DIM", "1024")),
                    "https://api.jina.ai/v1",
                    os.environ["JINA_API_KEY"],
                )
            )
        elif name == "cohere" and os.environ.get("COHERE_API_KEY"):
            chain.append(
                OpenAICompatEmbedder(
                    "cohere",
                    os.environ.get("COHERE_EMBED_MODEL", "embed-english-v3.0"),
                    int(os.environ.get("COHERE_EMBED_DIM", "1024")),
                    "https://api.cohere.ai/compatibility/v1",
                    os.environ["COHERE_API_KEY"],
                )
            )
        elif name == "ollama":
            chain.append(OllamaEmbedder())
    if not any(e.local for e in chain):
        chain.append(OllamaEmbedder())
    return chain


class Store:
    def __init__(self, db_path: Path = DB_PATH) -> None:
        self.db_path = db_path
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.conn = sqlite3.connect(db_path, check_same_thread=False)
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute(
            """CREATE TABLE IF NOT EXISTS chunks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                chunk_key TEXT UNIQUE NOT NULL,
                bank TEXT NOT NULL,
                source TEXT,
                conversation_id TEXT,
                title TEXT,
                role TEXT,
                ts TEXT,
                document_id TEXT,
                tags TEXT,
                text TEXT NOT NULL,
                sensitivity TEXT,
                local_only INTEGER NOT NULL DEFAULT 0,
                embedder TEXT NOT NULL,
                dim INTEGER NOT NULL,
                vector BLOB NOT NULL,
                created_at TEXT NOT NULL
            )"""
        )
        self.conn.execute("CREATE INDEX IF NOT EXISTS chunks_bank ON chunks(bank)")
        self.conn.execute("CREATE INDEX IF NOT EXISTS chunks_doc ON chunks(document_id)")
        self.conn.execute("CREATE INDEX IF NOT EXISTS chunks_source ON chunks(source)")
        self.conn.commit()
        self.indexes: dict[str, object] = {}
        self.ids: dict[str, np.ndarray] = {}

    def _index_path(self, embedder: str) -> Path:
        return self.db_path.parent / f"index_{embedder}.faiss"

    def _ensure_index(self, embedder: str, dim: int):
        if embedder in self.indexes:
            return self.indexes[embedder]
        path = self._index_path(embedder)
        if path.exists():
            index = faiss.read_index(str(path))
            ids = np.load(path.with_suffix(".ids.npy"))
        else:
            index = faiss.IndexIDMap2(faiss.IndexFlatIP(dim))
            rows = self.conn.execute(
                "SELECT id, vector FROM chunks WHERE embedder = ? ORDER BY id", (embedder,)
            ).fetchall()
            ids = np.array([r[0] for r in rows], dtype=np.int64)
            if rows:
                vecs = np.vstack([np.frombuffer(r[1], dtype=np.float32) for r in rows])
                index.add_with_ids(vecs, ids)
        self.indexes[embedder] = index
        self.ids[embedder] = ids
        return index

    def add_many(self, rows: list[dict]) -> int:
        if not rows:
            return 0
        added = 0
        with self.lock:
            for embedder_name in {r["embedder"] for r in rows}:
                group = [r for r in rows if r["embedder"] == embedder_name]
                dim = group[0]["dim"]
                index = self._ensure_index(embedder_name, dim)
                vecs = np.vstack([np.asarray(r["vector"], dtype=np.float32) for r in group])
                faiss.normalize_L2(vecs)
                ids: list[int] = []
                for r in group:
                    cur = self.conn.execute(
                        """INSERT OR IGNORE INTO chunks
                        (chunk_key,bank,source,conversation_id,title,role,ts,document_id,tags,text,
                         sensitivity,local_only,embedder,dim,vector,created_at)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                        (
                            r["chunk_key"], r["bank"], r.get("source"), r.get("conversation_id"),
                            r.get("title"), r.get("role"), r.get("ts"), r.get("document_id"),
                            json.dumps(r.get("tags") or []), r["text"], r.get("sensitivity"),
                            1 if r.get("local_only") else 0, embedder_name, dim,
                            np.asarray(r["vector"], dtype=np.float32).tobytes(),
                            time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                        ),
                    )
                    if cur.rowcount:
                        ids.append(cur.lastrowid)
                        added += 1
                if ids:
                    index.add_with_ids(vecs, np.asarray(ids, dtype=np.int64))
                    self.ids[embedder_name] = np.concatenate([self.ids[embedder_name], np.asarray(ids)])
            self.conn.commit()
            self.save()
        return added

    def save(self) -> None:
        for name, index in self.indexes.items():
            path = self._index_path(name)
            faiss.write_index(index, str(path))
            np.save(path.with_suffix(".ids.npy"), self.ids[name])

    def search(self, bank: str, embedder: Embedder, query: str, limit: int, local_only: bool):
        index = self._ensure_index(embedder.name, embedder.dim)
        if index.ntotal == 0:
            return []
        q = np.asarray(embedder.embed([query])[0], dtype=np.float32).reshape(1, -1)
        faiss.normalize_L2(q)
        scores, ids = index.search(q, min(limit * 4, index.ntotal))
        out = []
        for score, row_id in zip(scores[0], ids[0]):
            if row_id < 0:
                continue
            row = self.conn.execute(
                "SELECT bank,text,title,ts,document_id,source,local_only FROM chunks WHERE id = ?",
                (int(row_id),),
            ).fetchone()
            if not row or row[0] != bank:
                continue
            if local_only and not row[6]:
                continue
            out.append({"text": row[1], "title": row[2], "ts": row[3], "document_id": row[4],
                        "source": row[5], "score": float(score)})
            if len(out) >= limit:
                break
        return out

    def documents(self, bank: str, tags: list[str], limit: int):
        rows = self.conn.execute(
            "SELECT DISTINCT document_id, tags FROM chunks WHERE bank = ? AND document_id IS NOT NULL",
            (bank,),
        ).fetchall()
        out = []
        for doc_id, tags_json in rows:
            doc_tags = json.loads(tags_json or "[]")
            if tags and not all(t in doc_tags for t in tags):
                continue
            out.append(doc_id)
            if len(out) >= limit:
                break
        return out

    def delete_document(self, bank: str, document_id: str) -> int:
        with self.lock:
            ids = [r[0] for r in self.conn.execute(
                "SELECT id FROM chunks WHERE bank = ? AND document_id = ?", (bank, document_id)
            ).fetchall()]
            if not ids:
                return 0
            self.conn.execute("DELETE FROM chunks WHERE bank = ? AND document_id = ?", (bank, document_id))
            self.conn.commit()
            for name, index in self.indexes.items():
                index.remove_ids(np.asarray(ids, dtype=np.int64))
            self.save()
            return len(ids)

    def has_document(self, document_id: str) -> bool:
        return self.conn.execute(
            "SELECT 1 FROM chunks WHERE document_id = ? LIMIT 1", (document_id,)
        ).fetchone() is not None

    def bank_exists(self, bank: str) -> bool:
        return self.conn.execute("SELECT 1 FROM chunks WHERE bank = ? LIMIT 1", (bank,)).fetchone() is not None

    def banks(self):
        return [r[0] for r in self.conn.execute("SELECT DISTINCT bank FROM chunks ORDER BY bank")]

    def count(self):
        return self.conn.execute("SELECT COUNT(*) FROM chunks").fetchone()[0]


class Router:
    def __init__(self) -> None:
        self.store = Store()
        self.chain = build_embedders()
        self.health: dict[str, float] = {}
        self.health_lock = threading.Lock()

    def embedder(self, sensitive: bool) -> Embedder:
        candidates = [e for e in self.chain if e.local] if sensitive else list(self.chain)
        for candidate in candidates:
            with self.health_lock:
                if self.health.get(candidate.name, 0) > time.time():
                    return candidate
            try:
                candidate.embed(["health"])
                return candidate
            except Exception:
                with self.health_lock:
                    self.health[candidate.name] = time.time() + 300
        local = next((e for e in self.chain if e.local), None)
        if local is None:
            raise RuntimeError("no embedder available")
        return local

    def add_texts(self, bank: str, items: list[dict], operation_id: str | None = None) -> int:
        pending: list[tuple] = []
        chosen: dict[bool, Embedder] = {}
        for item in items:
            content = (item.get("content") or "").strip()
            if not content:
                continue
            document_id = item.get("document_id") or hashlib.sha256(content.encode()).hexdigest()[:24]
            tags = item.get("tags") or []
            for idx, chunk in enumerate(chunk_text(content)):
                sensitive, reasons = classify(chunk)
                if sensitive not in chosen:
                    chosen[sensitive] = self.embedder(sensitive)
                pending.append((chunk, item, idx, document_id, tags, sensitive, reasons, chosen[sensitive]))
        rows: list[dict] = []
        groups: dict[str, list[tuple]] = {}
        for entry in pending:
            groups.setdefault(entry[7].name, []).append(entry)
        for name, group in groups.items():
            embedder = group[0][7]
            texts = [g[0] for g in group]
            vectors: list[list[float]] = []
            for start in range(0, len(texts), 32):
                vectors.extend(embedder.embed(texts[start:start + 32]))
            for (chunk, item, idx, document_id, tags, sensitive, reasons, _), vector in zip(group, vectors):
                key_src = f"{bank}:{operation_id or ''}:{document_id}:{idx}:{hashlib.sha256(chunk.encode()).hexdigest()}"
                rows.append({
                    "chunk_key": hashlib.sha256(key_src.encode()).hexdigest(),
                    "bank": bank,
                    "source": item.get("source"),
                    "conversation_id": item.get("conversation_id"),
                    "title": item.get("title"),
                    "role": item.get("role"),
                    "ts": item.get("timestamp"),
                    "document_id": document_id,
                    "tags": tags,
                    "text": chunk,
                    "sensitivity": ",".join(reasons) or None,
                    "local_only": sensitive,
                    "embedder": name,
                    "dim": embedder.dim,
                    "vector": vector,
                })
        return self.store.add_many(rows)

    def recall(self, bank: str, query: str, limit: int = 8) -> list[dict]:
        sensitive, _ = classify(query)
        results: list[dict] = []
        for embedder in self.chain:
            if sensitive and not embedder.local:
                continue
            try:
                results.extend(self.store.search(bank, embedder, query, limit, sensitive))
            except Exception:
                continue
        results.sort(key=lambda r: r["score"], reverse=True)
        seen = set()
        out = []
        for row in results:
            if row["text"] in seen:
                continue
            seen.add(row["text"])
            out.append(row)
            if len(out) >= limit:
                break
        return out
