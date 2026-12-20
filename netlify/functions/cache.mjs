import { createCacheFromSettings } from "./lib/cache.mjs";
import { getSettings } from "./lib/config.mjs";
import { flattenProfile, profilesToCsvString } from "./lib/csv.mjs";
import { csvResponse, errorResponse, jsonResponse } from "./lib/http.mjs";
import { normalizeLinkedinUrl } from "./lib/url.mjs";

export async function handler(event) {
  try {
    const settings = getSettings();
    const cache = createCacheFromSettings(settings);
    const params = event.queryStringParameters || {};

    if (event.httpMethod === "GET") {
      const items = await cache.listAll();
      if (params.format === "csv") {
        if (items.length === 0) {
          return jsonResponse(404, { detail: "No cached profiles to export." });
        }
        return csvResponse(profilesToCsvString(items), "linkedin_cached_profiles.csv");
      }

      const flattened = items.map((item) =>
        flattenProfile(item.data, item.normalized_url)
      );
      return jsonResponse(200, {
        count: items.length,
        database_backend: cache.backendName,
        profiles: items,
        flattened_profiles: flattened,
      });
    }

    if (event.httpMethod === "DELETE") {
      if (params.url) {
        const { normalizedUrl } = normalizeLinkedinUrl(params.url);
        const deleted = await cache.delete(normalizedUrl);
        return jsonResponse(200, {
          deleted: deleted ? 1 : 0,
          remaining: await cache.count(),
        });
      }
      const deleted = await cache.clear();
      return jsonResponse(200, { deleted, remaining: 0 });
    }

    return jsonResponse(405, { detail: "Method not allowed" });
  } catch (err) {
    return errorResponse(err);
  }
}
