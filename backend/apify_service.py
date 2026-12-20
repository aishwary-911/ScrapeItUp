"""Service wrapper around the Apify Python client with BYOK support and caching."""

from __future__ import annotations

from decimal import Decimal
import inspect
from typing import Any

from apify_client import ApifyClient

from backend.cache import ProfileCache, normalize_linkedin_url
from backend.config import Settings

ACTOR_ID = "supreme_coder/linkedin-profile-scraper"


def _extract_item_slug(item: dict[str, Any]) -> str | None:
    """Attempt to resolve a LinkedIn profile slug from a scraped Actor item."""
    for key in ("inputUrl", "profileUrl", "linkedinUrl", "url"):
        val = item.get(key)
        if isinstance(val, str) and val.strip():
            try:
                _, slug = normalize_linkedin_url(val)
                return slug
            except ValueError:
                pass

    for key in ("username", "publicIdentifier"):
        val = item.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip().lower()

    return None


def _call_actor(
    client: ApifyClient,
    run_input: dict[str, Any],
    max_total_charge_usd: float,
) -> dict[str, Any]:
    """Invoke the Apify Actor using the official apify-client pattern."""
    actor = client.actor(ACTOR_ID)
    sig = inspect.signature(actor.call)
    kwargs: dict[str, Any] = {"run_input": run_input}
    if "max_total_charge_usd" in sig.parameters:
        kwargs["max_total_charge_usd"] = Decimal(str(max_total_charge_usd))
    return actor.call(**kwargs)


def verify_apify_token(token: str) -> dict[str, Any]:
    """Validate an Apify API token via Apify's user endpoint without spending credits."""
    cleaned = token.strip()
    if not cleaned:
        raise ValueError("Please paste an Apify API token to verify.")

    client = ApifyClient(cleaned)
    user_info = client.user().get()
    if not user_info:
        raise ValueError("Could not verify Apify token. Check that it is valid.")

    plan = user_info.get("plan") if isinstance(user_info, dict) else {}
    return {
        "valid": True,
        "username": user_info.get("username", ""),
        "email": user_info.get("email", ""),
        "plan_id": plan.get("id", "") if isinstance(plan, dict) else "",
    }


def analyze_profiles(
    raw_urls: list[str],
    settings: Settings,
    cache: ProfileCache,
    apify_token: str = "",
    scrape_company: bool = False,
    find_contacts: bool = False,
    contact_compass_token: str = "",
    bypass_cache: bool = False,
) -> dict[str, Any]:
    """Analyze LinkedIn profile URLs using cache first, then the user's BYOK (or fallback) Apify token."""
    normalized_entries: list[tuple[str, str]] = []
    seen: set[str] = set()
    invalid_urls: list[str] = []

    for raw in raw_urls:
        if not raw or not raw.strip():
            continue
        try:
            norm_url, slug = normalize_linkedin_url(raw)
        except ValueError as exc:
            invalid_urls.append(str(exc))
            continue

        if norm_url not in seen:
            seen.add(norm_url)
            normalized_entries.append((norm_url, slug))

    if invalid_urls:
        raise ValueError(" | ".join(invalid_urls))

    if not normalized_entries:
        raise ValueError("Please provide at least one valid LinkedIn profile URL.")

    cached_results: dict[str, dict[str, Any]] = {}
    uncached_entries: list[tuple[str, str]] = []

    for norm_url, slug in normalized_entries:
        if not bypass_cache:
            cached = cache.get(norm_url, settings.cache_ttl_days)
            if cached is not None:
                cached_results[norm_url] = {
                    "normalized_url": norm_url,
                    "slug": slug,
                    "source": "cache",
                    "fetched_at": cached["fetched_at"],
                    "data": cached["data"],
                }
                continue
        uncached_entries.append((norm_url, slug))

    dataset_url: str | None = None
    scraped_results: dict[str, dict[str, Any]] = {}

    if uncached_entries:
        if len(uncached_entries) > settings.max_urls_per_run:
            raise ValueError(
                f"Batch limit exceeded: {len(uncached_entries)} uncached URLs requested, "
                f"but MAX_URLS_PER_RUN is set to {settings.max_urls_per_run} to protect credits."
            )

        effective_token = apify_token.strip() or settings.apify_api_token
        if not effective_token:
            raise ValueError(
                "BYOK required: paste your free Apify API token in the UI to scrape uncached profiles."
            )

        effective_compass = (
            contact_compass_token.strip() or settings.contact_compass_token
        )
        run_input = {
            "urls": [{"url": norm_url} for norm_url, _ in uncached_entries],
            "scrapeCompany": scrape_company,
            "findContacts": find_contacts,
            "findContacts.contactCompassToken": effective_compass,
        }

        client = ApifyClient(effective_token)
        run = _call_actor(
            client=client,
            run_input=run_input,
            max_total_charge_usd=settings.max_total_charge_usd,
        )

        dataset_id = run.get("defaultDatasetId") if isinstance(run, dict) else None
        if not dataset_id:
            raise RuntimeError("Apify Actor finished without a defaultDatasetId.")

        dataset_url = f"https://console.apify.com/storage/datasets/{dataset_id}"
        items = list(client.dataset(dataset_id).iterate_items())

        slug_to_norm = {slug: norm_url for norm_url, slug in uncached_entries}
        unmatched_items: list[dict[str, Any]] = []

        for item in items:
            if not isinstance(item, dict):
                continue
            item_slug = _extract_item_slug(item)
            if item_slug and item_slug in slug_to_norm:
                norm_url = slug_to_norm[item_slug]
                fetched_at = cache.upsert(norm_url, item_slug, item)
                scraped_results[norm_url] = {
                    "normalized_url": norm_url,
                    "slug": item_slug,
                    "source": "apify",
                    "fetched_at": fetched_at,
                    "data": item,
                }
            else:
                unmatched_items.append(item)

        remaining_urls = [
            (norm_url, slug)
            for norm_url, slug in uncached_entries
            if norm_url not in scraped_results
        ]
        for (norm_url, slug), item in zip(remaining_urls, unmatched_items):
            fetched_at = cache.upsert(norm_url, slug, item)
            scraped_results[norm_url] = {
                "normalized_url": norm_url,
                "slug": slug,
                "source": "apify",
                "fetched_at": fetched_at,
                "data": item,
            }

    ordered_profiles: list[dict[str, Any]] = []
    missing_urls: list[str] = []
    for norm_url, _ in normalized_entries:
        if norm_url in cached_results:
            ordered_profiles.append(cached_results[norm_url])
        elif norm_url in scraped_results:
            ordered_profiles.append(scraped_results[norm_url])
        else:
            missing_urls.append(norm_url)

    return {
        "profiles": ordered_profiles,
        "cached_count": len(cached_results),
        "scraped_count": len(scraped_results),
        "missing_urls": missing_urls,
        "dataset_url": dataset_url,
    }
