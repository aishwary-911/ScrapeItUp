import { pollAnalysisStatus } from "./lib/apify.mjs";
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
      bucket: "analyze-status",
      limit: 120,
      windowSec: settings.rateLimitWindowSec,
    });

    const body = parseJsonBody(event);
    const result = await pollAnalysisStatus({
      runId: body.run_id,
      uncachedUrls: Array.isArray(body.uncached_urls) ? body.uncached_urls : [],
      userId: user.id,
      settings,
      store,
      apifyToken: body.apify_token || "",
    });

    result.flattened_scraped_profiles = result.scraped_profiles.map((p, i) =>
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
