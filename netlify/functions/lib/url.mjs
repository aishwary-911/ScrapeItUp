import { HttpError } from "./http.mjs";

const LINKEDIN_SLUG_RE = /^\/in\/([^/?#]+)/;

/**
 * Validate and normalize a LinkedIn profile URL to https://www.linkedin.com/in/<slug>.
 */
export function normalizeLinkedinUrl(rawUrl) {
  const cleaned = String(rawUrl || "").trim();
  if (!cleaned) {
    throw new HttpError(400, "Empty URL provided.");
  }

  const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new HttpError(400, `Invalid URL: ${rawUrl}`);
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) {
    throw new HttpError(400, `Not a LinkedIn URL: ${rawUrl}`);
  }

  const match = LINKEDIN_SLUG_RE.exec(parsed.pathname);
  if (!match) {
    throw new HttpError(
      400,
      `Expected a LinkedIn profile URL like https://www.linkedin.com/in/username (got: ${rawUrl})`
    );
  }

  const slug = decodeURIComponent(match[1]).trim().toLowerCase();
  return {
    normalizedUrl: `https://www.linkedin.com/in/${slug}`,
    slug,
  };
}

/**
 * Normalize and deduplicate a list of raw LinkedIn URLs while preserving order.
 */
export function normalizeUrlList(rawUrls) {
  if (!Array.isArray(rawUrls)) {
    throw new HttpError(400, "urls must be an array.");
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
