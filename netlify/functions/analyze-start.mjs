import { startAnalysis } from "./lib/apify.mjs";
import { requireAuth } from "./lib/auth.mjs";
import { createStoreFromSettings } from "./lib/cache.mjs";
import { getSettings } from "./lib/config.mjs";
import { flattenProfile } from "./lib/csv.mjs";
import {
  assertSameOriginOrAllowed,
  errorResponse,
  handlePreflight,
  jsonResponse,
  parseJsonBody,
} from "./lib/http.mjs";
import { enforceRateLimit } from "./lib/rateLimit.mjs";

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
      bucket: "analyze-start",
      limit: 15,
      windowSec: settings.rateLimitWindowSec,
    });

    const body = parseJsonBody(event);
    const result = await startAnalysis({
      rawUrls: body.urls,
      userId: user.id,
      settings,
      store,
      apifyToken: body.apify_token || "",
      scrapeCompany: Boolean(body.scrape_company),
      findContacts: Boolean(body.find_contacts),
      contactCompassToken: body.contact_compass_token || "",
      bypassCache: Boolean(body.bypass_cache),
    });

    result.flattened_cached_profiles = result.cached_profiles.map((p, i) =>
      flattenProfile(p.data, p.normalized_url, {
        sNo: i + 1,
        fetchedAt: p.fetched_at,
      })
    );
    return jsonResponse(200, result, event, settings);
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
