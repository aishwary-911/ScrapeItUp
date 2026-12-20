import { pollAnalysisStatus } from "./lib/apify.mjs";
import { createCacheFromSettings } from "./lib/cache.mjs";
import { getSettings } from "./lib/config.mjs";
import { flattenProfile } from "./lib/csv.mjs";
import { errorResponse, jsonResponse, parseJsonBody } from "./lib/http.mjs";

export async function handler(event) {
  if (event.httpMethod !== "POST") {
    return jsonResponse(405, { detail: "Method not allowed" });
  }
  try {
    const body = parseJsonBody(event);
    const settings = getSettings();
    const cache = createCacheFromSettings(settings);

    const result = await pollAnalysisStatus({
      runId: body.run_id,
      uncachedUrls: Array.isArray(body.uncached_urls) ? body.uncached_urls : [],
      settings,
      cache,
      apifyToken: body.apify_token || "",
    });

    result.flattened_scraped_profiles = result.scraped_profiles.map((p) =>
      flattenProfile(p.data, p.normalized_url)
    );
    return jsonResponse(200, result);
  } catch (err) {
    return errorResponse(err);
  }
}
