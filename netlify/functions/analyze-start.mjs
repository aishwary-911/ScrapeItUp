import { startAnalysis } from "./lib/apify.mjs";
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

    const result = await startAnalysis({
      rawUrls: body.urls,
      settings,
      cache,
      apifyToken: body.apify_token || "",
      scrapeCompany: Boolean(body.scrape_company),
      findContacts: Boolean(body.find_contacts),
      contactCompassToken: body.contact_compass_token || "",
      bypassCache: Boolean(body.bypass_cache),
    });

    result.flattened_cached_profiles = result.cached_profiles.map((p) =>
      flattenProfile(p.data, p.normalized_url)
    );
    return jsonResponse(200, result);
  } catch (err) {
    return errorResponse(err);
  }
}
