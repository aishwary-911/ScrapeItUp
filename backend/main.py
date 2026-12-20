"""FastAPI web server for the BYOK LinkedIn Profile Analyzer & CSV Exporter."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from apify_client.errors import ApifyApiError
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.apify_service import analyze_profiles, verify_apify_token
from backend.cache import ProfileCache, normalize_linkedin_url
from backend.config import BASE_DIR, Settings, get_settings
from backend.csv_exporter import flatten_profile, profiles_to_csv_bytes

STATIC_DIR = Path(BASE_DIR) / "static"


def build_cache(settings: Settings) -> ProfileCache:
    """Create a ProfileCache bound to Supabase Postgres or local SQLite."""
    return ProfileCache(db_path=settings.db_path, database_url=settings.database_url)


app = FastAPI(
    title="LinkedIn Profile Analyzer (BYOK)",
    description="Analyze LinkedIn profiles via Apify BYOK with Supabase/SQLite caching and CSV export.",
    version="2.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().allowed_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


class VerifyTokenRequest(BaseModel):
    """Request payload for /api/verify-token."""

    apify_token: str = Field(..., min_length=1)


class AnalyzeRequest(BaseModel):
    """Request payload for /api/analyze."""

    urls: list[str] = Field(..., min_length=1)
    apify_token: str = ""
    scrape_company: bool = False
    find_contacts: bool = False
    contact_compass_token: str = ""
    bypass_cache: bool = False


class ExportCsvRequest(BaseModel):
    """Request payload for /api/export-csv."""

    profiles: list[dict[str, Any]] = Field(..., min_length=1)


@app.get("/", include_in_schema=False)
async def serve_index() -> FileResponse:
    """Serve the single-page web UI."""
    index_path = STATIC_DIR / "index.html"
    if not index_path.exists():
        raise HTTPException(status_code=404, detail="Frontend index.html not found.")
    return FileResponse(index_path)


@app.get("/api/health")
async def health() -> dict[str, Any]:
    """Return server status, BYOK mode, database backend, credit limits, and cache stats."""
    settings = get_settings()
    cache = build_cache(settings)
    return {
        "status": "ok",
        "byok_required": not bool(settings.apify_api_token),
        "server_token_configured": bool(settings.apify_api_token),
        "database_backend": cache.backend_name,
        "max_urls_per_run": settings.max_urls_per_run,
        "max_total_charge_usd": settings.max_total_charge_usd,
        "cache_ttl_days": settings.cache_ttl_days,
        "cached_profiles_count": cache.count(),
    }


@app.post("/api/verify-token")
async def verify_token(payload: VerifyTokenRequest) -> dict[str, Any]:
    """Verify a user's BYOK Apify API token via Apify's user endpoint."""
    try:
        return await asyncio.to_thread(verify_apify_token, payload.apify_token)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ApifyApiError as exc:
        raise HTTPException(status_code=401, detail=f"Invalid Apify token: {exc}") from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Token verification failed: {exc}") from exc


@app.post("/api/analyze")
async def analyze(payload: AnalyzeRequest) -> dict[str, Any]:
    """Analyze LinkedIn profile URLs, serving cached results first and calling Apify for misses."""
    settings = get_settings()
    cache = build_cache(settings)
    try:
        result = await asyncio.to_thread(
            analyze_profiles,
            raw_urls=payload.urls,
            settings=settings,
            cache=cache,
            apify_token=payload.apify_token,
            scrape_company=payload.scrape_company,
            find_contacts=payload.find_contacts,
            contact_compass_token=payload.contact_compass_token,
            bypass_cache=payload.bypass_cache,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ApifyApiError as exc:
        status_code = getattr(exc, "status_code", 502) or 502
        raise HTTPException(
            status_code=400 if 400 <= status_code < 500 else 502,
            detail=f"Apify API error: {exc}",
        ) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Unexpected error: {exc}") from exc

    flattened = [
        flatten_profile(p.get("data", {}), fallback_url=p.get("normalized_url", ""))
        for p in result["profiles"]
    ]
    result["flattened_profiles"] = flattened
    result["cached_profiles_count"] = cache.count()
    return result


@app.post("/api/export-csv")
async def export_csv(payload: ExportCsvRequest) -> Response:
    """Convert analyzed profile objects into a downloadable UTF-8 CSV file."""
    csv_bytes = profiles_to_csv_bytes(payload.profiles)
    return Response(
        content=csv_bytes,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="linkedin_profiles.csv"'
        },
    )


@app.get("/api/cache")
async def get_cache() -> dict[str, Any]:
    """List all cached LinkedIn profiles."""
    settings = get_settings()
    cache = build_cache(settings)
    items = cache.list_all()
    flattened = [
        flatten_profile(item["data"], fallback_url=item["normalized_url"])
        for item in items
    ]
    return {
        "count": len(items),
        "database_backend": cache.backend_name,
        "profiles": items,
        "flattened_profiles": flattened,
    }


@app.get("/api/cache/export-csv")
async def export_cache_csv() -> Response:
    """Export all cached profiles as a CSV file without calling Apify."""
    settings = get_settings()
    cache = build_cache(settings)
    items = cache.list_all()
    if not items:
        raise HTTPException(status_code=404, detail="No cached profiles to export.")
    csv_bytes = profiles_to_csv_bytes(items)
    return Response(
        content=csv_bytes,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="linkedin_cached_profiles.csv"'
        },
    )


@app.delete("/api/cache")
async def remove_cache(url: str | None = Query(default=None)) -> dict[str, Any]:
    """Clear all cached profiles or delete a single profile by URL."""
    settings = get_settings()
    cache = build_cache(settings)
    if url:
        try:
            norm_url, _ = normalize_linkedin_url(url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        deleted = cache.delete(norm_url)
        return {"deleted": int(deleted), "remaining": cache.count()}

    removed = cache.clear()
    return {"deleted": removed, "remaining": 0}


if STATIC_DIR.exists():
    app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="static_root")

