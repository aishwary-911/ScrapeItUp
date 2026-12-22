import { HttpError } from "./http.mjs";

const LINKEDIN_SLUG_RE = /^\/in\/([^/?#]+)/;
const MAX_URLS_ARRAY = 100;
const MAX_URL_LENGTH = 500;

/**
 * Validate and normalize a LinkedIn profile URL to https://www.linkedin.com/in/<slug>.
 */
export function normalizeLinkedinUrl(rawUrl) {
  const cleaned = String(rawUrl || "").trim();
  if (!cleaned) {
    throw new HttpError(400, "Empty URL provided.");
  }
  if (cleaned.length > MAX_URL_LENGTH) {
    throw new HttpError(400, `URL exceeds maximum length of ${MAX_URL_LENGTH} characters.`);
  }

  const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new HttpError(400, "Invalid LinkedIn profile URL format.");
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) {
    throw new HttpError(400, "Only linkedin.com profile URLs are allowed.");
  }

  const match = LINKEDIN_SLUG_RE.exec(parsed.pathname);
  if (!match) {
    throw new HttpError(
      400,
      "Expected a LinkedIn profile URL like https://www.linkedin.com/in/username."
    );
  }

  let slug;
  try {
    slug = decodeURIComponent(match[1]).trim().toLowerCase();
  } catch {
    throw new HttpError(400, "Invalid characters in LinkedIn profile slug.");
  }

  if (!slug || slug.length > 200 || /[\s<>"'`]/.test(slug)) {
    throw new HttpError(400, "Invalid LinkedIn profile slug.");
  }

  return {
    normalizedUrl: `https://www.linkedin.com/in/${encodeURIComponent(slug)}`,
    slug,
  };
}

/**
 * Normalize and deduplicate a bounded list of raw LinkedIn URLs while preserving order.
 */
export function normalizeUrlList(rawUrls) {
  if (!Array.isArray(rawUrls)) {
    throw new HttpError(400, "urls must be an array.");
  }
  if (rawUrls.length > MAX_URLS_ARRAY) {
    throw new HttpError(400, `Too many URLs in one request (max ${MAX_URLS_ARRAY}).`);
  }

  const seen = new Set();
  const entries = [];
  for (const raw of rawUrls) {
    if (!raw || !String(raw).trim()) continue;
    const entry = normalizeLinkedinUrl(raw);
    if (!seen.has(entry.normalizedUrl)) {
      seen.add(entry.normalizedUrl);
      entries.push(entry);
    }
  }

  if (entries.length === 0) {
    throw new HttpError(400, "Please provide at least one valid LinkedIn profile URL.");
  }
  return entries;
}
