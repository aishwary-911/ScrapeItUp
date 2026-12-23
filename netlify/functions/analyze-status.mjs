import { requireAuth } from "./lib/auth.mjs";
import { pollAnalysisStatus } from "./lib/scraper.mjs";
import { createStoreFromSettings } from "./lib/cache.mjs";
import { getSettings } from "./lib/config.mjs";
import { extractRawScrapedProfileFields, flattenProfile } from "./lib/csv.mjs";
import {
  assertSameOriginOrAllowed,
  errorResponse,
  handlePreflight,
  jsonResponse,
  parseJsonBody,
} from "./lib/http.mjs";
import { enforceRateLimit } from "./lib/rateLimit.mjs";

function lookupMeta(inputMeta, normalizedUrl) {
  if (!inputMeta || typeof inputMeta !== "object") return {};
  return inputMeta[normalizedUrl] || inputMeta[String(normalizedUrl).toLowerCase()] || {};
}

export async function handler(event) {
  const settings = getSettings();
  if (event.httpMethod === "OPTIONS") {
    return handlePreflight(event, settings);
  }
  if (event.httpMethod !== "POST") {
    return jsonResponse(405, { detail: "Method not allowed" }, event, settings);
  }

  try {
    assertSameOriginOrAllowed(event, settings);
    const user = requireAuth(event, settings);
    const store = createStoreFromSettings(settings);

    await enforceRateLimit({
      store,
      event,
      bucket: "analyze-status",
      limit: 120,
      windowSec: settings.rateLimitWindowSec,
      subject: user.id,
    });

    const body = parseJsonBody(event);
    const inputMeta =
      body.input_metadata && typeof body.input_metadata === "object"
        ? body.input_metadata
        : {};

    const result = await pollAnalysisStatus({
      runId: body.run_id,
      uncachedUrls: Array.isArray(body.uncached_urls) ? body.uncached_urls : [],
      userId: user.id,
      userRole: user.role,
      settings,
      store,
    });

    result.flattened_scraped_profiles = result.scraped_profiles.map((p, i) =>
      flattenProfile(p.data, p.normalized_url, {
        sNo: i + 1,
        fetchedAt: p.fetched_at,
        meta: lookupMeta(inputMeta, p.normalized_url),
      })
    );
    result.raw_scraped_scraped = result.scraped_profiles.map((p) =>
      extractRawScrapedProfileFields(p.data, p.normalized_url)
    );
    return jsonResponse(200, result, event, settings);
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
