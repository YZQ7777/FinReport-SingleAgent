import json
import sqlite3
import time
from pathlib import Path
from typing import Any

from app.config import settings


def _connect() -> sqlite3.Connection:
    db_path = Path(settings.cache_db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    return sqlite3.connect(db_path, timeout=10)


def init_cache_db() -> None:
    with _connect() as conn:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS request_cache (
                namespace TEXT NOT NULL,
                cache_key TEXT NOT NULL,
                value_json TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (namespace, cache_key)
            )
            """
        )
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_request_cache_expires_at
            ON request_cache (expires_at)
            """
        )


def get_cached_json(namespace: str, cache_key: str) -> Any | None:
    now = int(time.time())
    with _connect() as conn:
        row = conn.execute(
            """
            SELECT value_json, expires_at
            FROM request_cache
            WHERE namespace = ? AND cache_key = ?
            """,
            (namespace, cache_key),
        ).fetchone()

        if row is None:
            return None

        value_json, expires_at = row
        if expires_at <= now:
            conn.execute(
                "DELETE FROM request_cache WHERE namespace = ? AND cache_key = ?",
                (namespace, cache_key),
            )
            return None

        return json.loads(value_json)


def set_cached_json(namespace: str, cache_key: str, value: Any, ttl_seconds: int) -> None:
    now = int(time.time())
    ttl = max(int(ttl_seconds), 1)
    expires_at = now + ttl
    payload = json.dumps(value, ensure_ascii=False)

    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO request_cache (namespace, cache_key, value_json, expires_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(namespace, cache_key) DO UPDATE SET
                value_json = excluded.value_json,
                expires_at = excluded.expires_at,
                updated_at = excluded.updated_at
            """,
            (namespace, cache_key, payload, expires_at, now, now),
        )
        conn.execute("DELETE FROM request_cache WHERE expires_at <= ?", (now,))
