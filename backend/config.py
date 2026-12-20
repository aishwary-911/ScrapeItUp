"""Application configuration loaded from environment variables and .env."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


@dataclass(frozen=True)
class Settings:
    """Runtime configuration for the LinkedIn Profile Analyzer."""

    apify_api_token: str
    contact_compass_token: str
    database_url: str
    cache_ttl_days: int
    max_urls_per_run: int
    max_total_charge_usd: float
    allowed_origins: list[str]
    db_path: Path


def get_settings() -> Settings:
    """Load current configuration settings from environment variables."""
    data_dir = BASE_DIR / "data"
    data_dir.mkdir(parents=True, exist_ok=True)

    raw_origins = os.getenv("ALLOWED_ORIGINS", "*").strip()
    allowed_origins = [o.strip() for o in raw_origins.split(",") if o.strip()] or ["*"]

    return Settings(
        apify_api_token=os.getenv("APIFY_API_TOKEN", "").strip(),
        contact_compass_token=os.getenv("CONTACT_COMPASS_TOKEN", "").strip(),
        database_url=os.getenv("DATABASE_URL", "").strip(),
        cache_ttl_days=max(1, int(os.getenv("CACHE_TTL_DAYS", "30"))),
        max_urls_per_run=max(1, int(os.getenv("MAX_URLS_PER_RUN", "10"))),
        max_total_charge_usd=max(0.01, float(os.getenv("MAX_TOTAL_CHARGE_USD", "0.50"))),
        allowed_origins=allowed_origins,
        db_path=Path(os.getenv("PROFILE_CACHE_DB", str(data_dir / "profiles_cache.db"))),
    )
