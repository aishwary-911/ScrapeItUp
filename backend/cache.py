"""Dual-backend profile cache (Supabase PostgreSQL or local SQLite) and URL normalization."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import sqlite3
from typing import Any
from urllib.parse import urlparse

import psycopg

LINKEDIN_SLUG_RE = re.compile(r"^/in/([^/?#]+)")


def normalize_linkedin_url(raw_url: str) -> tuple[str, str]:
    """Validate and normalize a LinkedIn profile URL.

    Returns a tuple of (normalized_url, slug). Raises ValueError for invalid URLs.
    """
    cleaned = raw_url.strip()
    if not cleaned:
        raise ValueError("Empty URL provided.")

    if not re.match(r"^https?://", cleaned, re.IGNORECASE):
        cleaned = f"https://{cleaned}"

    parsed = urlparse(cleaned)
    host = parsed.netloc.lower()
    if host.startswith("www."):
        host = host[4:]

    if host != "linkedin.com" and not host.endswith(".linkedin.com"):
        raise ValueError(f"Not a LinkedIn URL: {raw_url}")

    match = LINKEDIN_SLUG_RE.match(parsed.path)
    if not match:
        raise ValueError(
            f"Expected a LinkedIn profile URL like https://www.linkedin.com/in/username (got: {raw_url})"
        )

    slug = match.group(1).strip().lower()
    normalized = f"https://www.linkedin.com/in/{slug}"
    return normalized, slug


def _parse_datetime(value: Any) -> datetime:
    """Normalize a database timestamp (datetime or ISO string) to UTC datetime."""
    if isinstance(value, datetime):
        dt = value
    else:
        dt = datetime.fromisoformat(str(value))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _decode_json(value: Any) -> dict[str, Any]:
    """Decode a JSON/JSONB database value into a dictionary."""
    if isinstance(value, dict):
        return value
    return json.loads(value)


def _ensure_ssl_in_url(database_url: str) -> str:
    """Append sslmode=require for remote Postgres connections if missing."""
    if "sslmode=" in database_url:
        return database_url
    separator = "&" if "?" in database_url else "?"
    return f"{database_url}{separator}sslmode=require"


class ProfileCache:
    """Unified cache interface backed by Supabase Postgres when DATABASE_URL is set, else SQLite."""

    def __init__(self, db_path: Path, database_url: str = "") -> None:
        self.db_path = db_path
        self.database_url = database_url.strip()
        self.is_postgres = self.database_url.startswith(("postgres://", "postgresql://"))
        self.backend_name = "supabase_postgres" if self.is_postgres else "sqlite"

    def _connect(self):
        if self.is_postgres:
            return psycopg.connect(_ensure_ssl_in_url(self.database_url))
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        return sqlite3.connect(self.db_path)

    def _ph(self) -> str:
        return "%s" if self.is_postgres else "?"

    def init_db(self) -> None:
        """Create the profile_cache table and index if they do not exist."""
        with self._connect() as conn:
            if self.is_postgres:
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS profile_cache (
                        normalized_url TEXT PRIMARY KEY,
                        slug TEXT NOT NULL,
                        raw_json JSONB NOT NULL,
                        fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                    )
                    """
                )
            else:
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS profile_cache (
                        normalized_url TEXT PRIMARY KEY,
                        slug TEXT NOT NULL,
                        raw_json TEXT NOT NULL,
                        fetched_at TEXT NOT NULL
                    )
                    """
                )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_profile_cache_slug ON profile_cache(slug)"
            )
            conn.commit()

    def get(self, normalized_url: str, ttl_days: int) -> dict[str, Any] | None:
        """Return a cached profile dict if present and within ttl_days, else None."""
        self.init_db()
        ph = self._ph()
        with self._connect() as conn:
            row = conn.execute(
                f"SELECT raw_json, fetched_at FROM profile_cache WHERE normalized_url = {ph}",
                (normalized_url,),
            ).fetchone()

        if row is None:
            return None

        fetched_dt = _parse_datetime(row[1])
        cutoff = datetime.now(timezone.utc) - timedelta(days=ttl_days)
        if fetched_dt < cutoff:
            return None

        return {
            "data": _decode_json(row[0]),
            "fetched_at": fetched_dt.isoformat(),
        }

    def upsert(self, normalized_url: str, slug: str, data: dict[str, Any]) -> str:
        """Insert or update a cached profile record and return its ISO UTC timestamp."""
        self.init_db()
        now_dt = datetime.now(timezone.utc)
        now_iso = now_dt.isoformat()
        serialized = json.dumps(data, ensure_ascii=False)

        with self._connect() as conn:
            if self.is_postgres:
                conn.execute(
                    """
                    INSERT INTO profile_cache (normalized_url, slug, raw_json, fetched_at)
                    VALUES (%s, %s, %s::jsonb, %s)
                    ON CONFLICT (normalized_url) DO UPDATE SET
                        slug = EXCLUDED.slug,
                        raw_json = EXCLUDED.raw_json,
                        fetched_at = EXCLUDED.fetched_at
                    """,
                    (normalized_url, slug, serialized, now_dt),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO profile_cache (normalized_url, slug, raw_json, fetched_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(normalized_url) DO UPDATE SET
                        slug = excluded.slug,
                        raw_json = excluded.raw_json,
                        fetched_at = excluded.fetched_at
                    """,
                    (normalized_url, slug, serialized, now_iso),
                )
            conn.commit()
        return now_iso

    def list_all(self) -> list[dict[str, Any]]:
        """Return all cached profiles ordered by most recently fetched."""
        self.init_db()
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT normalized_url, slug, raw_json, fetched_at
                FROM profile_cache
                ORDER BY fetched_at DESC
                """
            ).fetchall()

        results: list[dict[str, Any]] = []
        for row in rows:
            results.append(
                {
                    "normalized_url": row[0],
                    "slug": row[1],
                    "data": _decode_json(row[2]),
                    "fetched_at": _parse_datetime(row[3]).isoformat(),
                }
            )
        return results

    def count(self) -> int:
        """Return the total number of cached profiles."""
        self.init_db()
        with self._connect() as conn:
            row = conn.execute("SELECT COUNT(*) FROM profile_cache").fetchone()
        return int(row[0]) if row else 0

    def delete(self, normalized_url: str) -> bool:
        """Delete a single cached profile by normalized URL."""
        self.init_db()
        ph = self._ph()
        with self._connect() as conn:
            cur = conn.execute(
                f"DELETE FROM profile_cache WHERE normalized_url = {ph}",
                (normalized_url,),
            )
            conn.commit()
        return (cur.rowcount or 0) > 0

    def clear(self) -> int:
        """Delete all cached profiles and return the count removed."""
        self.init_db()
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM profile_cache")
            conn.commit()
        return cur.rowcount or 0
