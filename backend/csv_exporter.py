"""Flatten LinkedIn profile JSON items and export them cleanly to CSV."""

from __future__ import annotations

import csv
import io
import json
from typing import Any

PRIORITY_COLUMNS = [
    "input_url",
    "profile_url",
    "username",
    "first_name",
    "last_name",
    "full_name",
    "headline",
    "job_title",
    "company_name",
    "company_linkedin_url",
    "industry",
    "location",
    "country",
    "followers",
    "connections",
    "verified",
    "email",
    "about",
    "current_company_details",
    "positions_summary",
    "education_summary",
    "skills",
    "certifications_summary",
    "languages",
    "honors_summary",
]

MAPPED_SOURCE_KEYS = {
    "inputUrl",
    "url",
    "profileUrl",
    "linkedinUrl",
    "username",
    "publicIdentifier",
    "firstName",
    "lastName",
    "fullName",
    "name",
    "headline",
    "occupation",
    "jobTitle",
    "title",
    "companyName",
    "company",
    "currentCompany",
    "companyLinkedinUrl",
    "companyUrl",
    "industry",
    "location",
    "geoLocationName",
    "country",
    "countryName",
    "followerCount",
    "followers",
    "followersCount",
    "connectionCount",
    "connections",
    "connectionsCount",
    "verified",
    "isVerified",
    "verificationInfo",
    "email",
    "emails",
    "about",
    "summary",
    "bio",
    "positions",
    "experience",
    "experiences",
    "education",
    "educations",
    "skills",
    "certifications",
    "languages",
    "honors",
    "honorsAndAwards",
}


def _first_present(item: dict[str, Any], *keys: str) -> Any:
    """Return the first non-None, non-empty value found among candidate keys."""
    for key in keys:
        val = item.get(key)
        if val is not None and val != "":
            return val
    return ""


def _stringify_value(val: Any) -> str:
    """Convert any scalar, list, or dict into a clean CSV cell string."""
    if val is None:
        return ""
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        return str(val)
    if isinstance(val, str):
        return val
    if isinstance(val, list):
        if all(isinstance(x, (str, int, float, bool)) for x in val):
            return "; ".join(str(x) for x in val)
        return json.dumps(val, ensure_ascii=False)
    if isinstance(val, dict):
        return json.dumps(val, ensure_ascii=False)
    return str(val)


def _format_positions(positions: Any) -> str:
    """Format work experience list into a readable semicolon-separated summary."""
    if not positions:
        return ""
    if not isinstance(positions, list):
        return _stringify_value(positions)

    parts: list[str] = []
    for pos in positions:
        if not isinstance(pos, dict):
            parts.append(str(pos))
            continue
        title = _first_present(pos, "title", "jobTitle", "position")
        company = _first_present(pos, "companyName", "company", "organization")
        start = _first_present(pos, "startDate", "start", "from")
        end = _first_present(pos, "endDate", "end", "to") or ("Present" if pos.get("current") else "")
        date_range = f"{start} - {end}".strip(" -")
        header = " @ ".join(p for p in [str(title), str(company)] if p)
        if date_range:
            header = f"{header} ({date_range})" if header else date_range
        desc = _first_present(pos, "description", "summary")
        if desc:
            header = f"{header}: {str(desc).strip()}"
        if header:
            parts.append(header)
    return " | ".join(parts)


def _format_educations(educations: Any) -> str:
    """Format education list into a readable summary."""
    if not educations:
        return ""
    if not isinstance(educations, list):
        return _stringify_value(educations)

    parts: list[str] = []
    for edu in educations:
        if not isinstance(edu, dict):
            parts.append(str(edu))
            continue
        school = _first_present(edu, "schoolName", "school", "institution")
        degree = _first_present(edu, "degree", "degreeName")
        field = _first_present(edu, "fieldOfStudy", "field")
        start = _first_present(edu, "startDate", "startYear", "start")
        end = _first_present(edu, "endDate", "endYear", "end")
        details = ", ".join(str(x) for x in [degree, field] if x)
        entry = f"{school}" if school else ""
        if details:
            entry = f"{entry} - {details}" if entry else details
        years = f"{start}-{end}".strip("-")
        if years:
            entry = f"{entry} ({years})" if entry else years
        if entry:
            parts.append(entry)
    return " | ".join(parts)


def _format_list_items(items: Any, name_keys: tuple[str, ...]) -> str:
    """Format generic lists of strings or dicts (skills, certifications, languages, honors)."""
    if not items:
        return ""
    if not isinstance(items, list):
        return _stringify_value(items)

    formatted: list[str] = []
    for entry in items:
        if isinstance(entry, str):
            formatted.append(entry)
        elif isinstance(entry, dict):
            primary = _first_present(entry, *name_keys)
            if primary:
                extra = _first_present(entry, "authority", "issuer", "proficiency", "level", "date")
                formatted.append(f"{primary} ({extra})" if extra else str(primary))
            else:
                formatted.append(json.dumps(entry, ensure_ascii=False))
        else:
            formatted.append(str(entry))
    return "; ".join(formatted)


def _sanitize_csv_cell(value: str) -> str:
    """Prevent spreadsheet formula injection while preserving normal numbers."""
    if not value:
        return ""
    if value[0] in ("=", "+", "@", "\t", "\r"):
        return f"'{value}"
    if value[0] == "-":
        try:
            float(value)
        except ValueError:
            return f"'{value}"
    return value


def flatten_profile(item: dict[str, Any], fallback_url: str = "") -> dict[str, str]:
    """Flatten a scraped LinkedIn profile dict into a single-level dict for CSV export."""
    positions = item.get("positions") or item.get("experience") or item.get("experiences")
    current_pos = positions[0] if isinstance(positions, list) and positions and isinstance(positions[0], dict) else {}

    company_val = _first_present(item, "companyName", "company") or _first_present(
        current_pos, "companyName", "company"
    )
    if isinstance(company_val, dict):
        company_name = _first_present(company_val, "name", "companyName")
        company_details = json.dumps(company_val, ensure_ascii=False)
    else:
        company_name = str(company_val) if company_val else ""
        company_details = _stringify_value(item.get("currentCompany"))

    first_name = str(_first_present(item, "firstName"))
    last_name = str(_first_present(item, "lastName"))
    full_name = str(_first_present(item, "fullName", "name") or f"{first_name} {last_name}".strip())

    flat: dict[str, str] = {
        "input_url": str(_first_present(item, "inputUrl", "url") or fallback_url),
        "profile_url": str(_first_present(item, "profileUrl", "linkedinUrl", "url") or fallback_url),
        "username": str(_first_present(item, "username", "publicIdentifier")),
        "first_name": first_name,
        "last_name": last_name,
        "full_name": full_name,
        "headline": str(_first_present(item, "headline", "occupation")),
        "job_title": str(_first_present(item, "jobTitle", "title") or _first_present(current_pos, "title", "jobTitle")),
        "company_name": str(company_name),
        "company_linkedin_url": str(
            _first_present(item, "companyLinkedinUrl", "companyUrl")
            or _first_present(current_pos, "companyUrl", "companyLinkedinUrl")
        ),
        "industry": str(_first_present(item, "industry")),
        "location": str(_first_present(item, "location", "geoLocationName")),
        "country": str(_first_present(item, "country", "countryName")),
        "followers": str(_first_present(item, "followerCount", "followers", "followersCount")),
        "connections": str(_first_present(item, "connectionCount", "connections", "connectionsCount")),
        "verified": _stringify_value(_first_present(item, "verified", "isVerified", "verificationInfo")),
        "email": _stringify_value(_first_present(item, "email", "emails")),
        "about": str(_first_present(item, "about", "summary", "bio")),
        "current_company_details": company_details,
        "positions_summary": _format_positions(positions),
        "education_summary": _format_educations(item.get("educations") or item.get("education")),
        "skills": _format_list_items(item.get("skills"), ("name", "skill", "title")),
        "certifications_summary": _format_list_items(
            item.get("certifications"), ("name", "title", "certificationName")
        ),
        "languages": _format_list_items(item.get("languages"), ("name", "language", "title")),
        "honors_summary": _format_list_items(
            item.get("honors") or item.get("honorsAndAwards"), ("title", "name")
        ),
    }

    # Include any extra keys returned by the Actor so all available info is preserved.
    for key, val in item.items():
        if key in MAPPED_SOURCE_KEYS or key in flat:
            continue
        flat[key] = _stringify_value(val)

    return {k: _sanitize_csv_cell(v) for k, v in flat.items()}


def profiles_to_csv_bytes(records: list[dict[str, Any]]) -> bytes:
    """Convert a list of profile wrapper dicts into UTF-8 BOM CSV bytes."""
    flattened_rows: list[dict[str, str]] = []
    extra_columns: list[str] = []

    for rec in records:
        raw_item = rec.get("data", rec)
        fallback_url = rec.get("normalized_url", "")
        row = flatten_profile(raw_item, fallback_url=fallback_url)
        flattened_rows.append(row)
        for col in row:
            if col not in PRIORITY_COLUMNS and col not in extra_columns:
                extra_columns.append(col)

    headers = PRIORITY_COLUMNS + extra_columns
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=headers, extrasaction="ignore")
    writer.writeheader()
    for row in flattened_rows:
        writer.writerow({h: row.get(h, "") for h in headers})

    return buffer.getvalue().encode("utf-8-sig")
