"""Automated unit and API tests for BYOK LinkedIn Profile Analyzer."""

from __future__ import annotations

import csv
import io
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from backend.cache import ProfileCache, normalize_linkedin_url
from backend.config import Settings
from backend.csv_exporter import flatten_profile, profiles_to_csv_bytes
from backend.main import app


SAMPLE_PROFILE = {
    "profileUrl": "https://www.linkedin.com/in/satyanadella/",
    "username": "satyanadella",
    "firstName": "Satya",
    "lastName": "Nadella",
    "fullName": "Satya Nadella",
    "headline": "Chairman and CEO at Microsoft",
    "jobTitle": "Chairman and CEO",
    "companyName": "Microsoft",
    "companyLinkedinUrl": "https://www.linkedin.com/company/microsoft/",
    "industry": "Software Development",
    "location": "Redmond, Washington, United States",
    "country": "United States",
    "followerCount": 11000000,
    "connectionCount": 500,
    "verified": True,
    "about": "Empowering every person and organization.",
    "positions": [
        {
            "title": "Chairman and CEO",
            "companyName": "Microsoft",
            "startDate": "2014-02",
            "current": True,
            "description": "Leading Microsoft.",
        }
    ],
    "educations": [
        {
            "schoolName": "University of Chicago Booth School of Business",
            "degree": "MBA",
            "startDate": "1994",
            "endDate": "1996",
        }
    ],
    "skills": ["Cloud Computing", "Enterprise Software"],
    "certifications": [{"name": "Example Cert", "authority": "Org"}],
    "languages": [{"name": "English", "proficiency": "Native"}],
    "honors": [{"title": "Padma Bhushan"}],
    "customExtraField": "PreservedValue",
}


def test_normalize_linkedin_url():
    norm, slug = normalize_linkedin_url("linkedin.com/in/WilliamHGates/?trk=123")
    assert norm == "https://www.linkedin.com/in/williamhgates"
    assert slug == "williamhgates"

    with pytest.raises(ValueError):
        normalize_linkedin_url("https://example.com/in/someone")

    with pytest.raises(ValueError):
        normalize_linkedin_url("https://www.linkedin.com/company/microsoft")


def test_sqlite_cache_roundtrip(tmp_path: Path):
    cache = ProfileCache(db_path=tmp_path / "cache.db")
    norm, slug = normalize_linkedin_url("https://www.linkedin.com/in/satyanadella/")
    cache.upsert(norm, slug, SAMPLE_PROFILE)

    hit = cache.get(norm, ttl_days=30)
    assert hit is not None
    assert hit["data"]["fullName"] == "Satya Nadella"
    assert cache.backend_name == "sqlite"


def test_flatten_and_csv_export():
    flat = flatten_profile(SAMPLE_PROFILE)
    assert flat["full_name"] == "Satya Nadella"
    assert flat["company_name"] == "Microsoft"
    assert flat["skills"] == "Cloud Computing; Enterprise Software"
    assert flat["customExtraField"] == "PreservedValue"

    dangerous = flatten_profile({"firstName": "=cmd|'/C calc'!A0", "followerCount": -10})
    assert dangerous["first_name"].startswith("'=")
    assert dangerous["followers"] == "-10"

    csv_bytes = profiles_to_csv_bytes(
        [{"normalized_url": "https://www.linkedin.com/in/satyanadella", "data": SAMPLE_PROFILE}]
    )
    decoded = csv_bytes.decode("utf-8-sig")
    reader = list(csv.DictReader(io.StringIO(decoded)))
    assert len(reader) == 1
    assert reader[0]["full_name"] == "Satya Nadella"
    assert reader[0]["customExtraField"] == "PreservedValue"


def test_byok_required_and_verify_token(tmp_path: Path):
    byok_settings = Settings(
        apify_api_token="",
        contact_compass_token="",
        database_url="",
        cache_ttl_days=30,
        max_urls_per_run=5,
        max_total_charge_usd=0.50,
        allowed_origins=["*"],
        db_path=tmp_path / "byok_cache.db",
    )

    client = TestClient(app)

    with patch("backend.main.get_settings", return_value=byok_settings):
        health_resp = client.get("/api/health")
        assert health_resp.status_code == 200
        assert health_resp.json()["byok_required"] is True
        assert health_resp.json()["database_backend"] == "sqlite"

        # Without user token and without server fallback, uncached scrape fails cleanly with 400
        missing_token_resp = client.post(
            "/api/analyze",
            json={"urls": ["https://www.linkedin.com/in/satyanadella/"]},
        )
        assert missing_token_resp.status_code == 400
        assert "BYOK required" in missing_token_resp.json()["detail"]

    mock_client = MagicMock()
    mock_user = MagicMock()
    mock_user.get.return_value = {"username": "demo_user", "plan": {"id": "FREE"}}
    mock_client.user.return_value = mock_user

    with patch("backend.apify_service.ApifyClient", return_value=mock_client):
        verify_resp = client.post(
            "/api/verify-token",
            json={"apify_token": "apify_api_user_token"},
        )
        assert verify_resp.status_code == 200
        assert verify_resp.json()["username"] == "demo_user"
        assert verify_resp.json()["plan_id"] == "FREE"


def test_api_analyze_byok_cache_hit_and_miss(tmp_path: Path):
    byok_settings = Settings(
        apify_api_token="",
        contact_compass_token="",
        database_url="",
        cache_ttl_days=30,
        max_urls_per_run=5,
        max_total_charge_usd=0.50,
        allowed_origins=["*"],
        db_path=tmp_path / "api_cache.db",
    )

    mock_client = MagicMock()
    mock_actor = MagicMock()
    mock_dataset = MagicMock()
    mock_actor.call.return_value = {"defaultDatasetId": "ds_123"}
    mock_dataset.iterate_items.return_value = [SAMPLE_PROFILE]
    mock_client.actor.return_value = mock_actor
    mock_client.dataset.return_value = mock_dataset

    client = TestClient(app)

    with (
        patch("backend.main.get_settings", return_value=byok_settings),
        patch("backend.apify_service.ApifyClient", return_value=mock_client) as apify_ctor,
    ):
        # First call with user's BYOK token: cache miss -> calls Apify once
        resp1 = client.post(
            "/api/analyze",
            json={
                "urls": ["https://www.linkedin.com/in/satyanadella/"],
                "apify_token": "user_byok_token_123",
            },
        )
        assert resp1.status_code == 200
        apify_ctor.assert_called_once_with("user_byok_token_123")
        body1 = resp1.json()
        assert body1["scraped_count"] == 1
        assert body1["cached_count"] == 0
        assert body1["dataset_url"] == "https://console.apify.com/storage/datasets/ds_123"
        assert mock_actor.call.call_count == 1

        # Second call even WITHOUT token: cache hit -> $0, does NOT call Apify
        resp2 = client.post(
            "/api/analyze",
            json={"urls": ["https://www.linkedin.com/in/satyanadella?utm_source=share"]},
        )
        assert resp2.status_code == 200
        body2 = resp2.json()
        assert body2["scraped_count"] == 0
        assert body2["cached_count"] == 1
        assert body2["profiles"][0]["source"] == "cache"
        assert mock_actor.call.call_count == 1

        export_resp = client.post("/api/export-csv", json={"profiles": body2["profiles"]})
        assert export_resp.status_code == 200
        assert "text/csv" in export_resp.headers["content-type"]
        assert "Satya Nadella" in export_resp.text

        cache_list = client.get("/api/cache")
        assert cache_list.status_code == 200
        assert cache_list.json()["count"] == 1

        clear_resp = client.delete("/api/cache")
        assert clear_resp.status_code == 200
        assert clear_resp.json()["deleted"] == 1
