import { createCacheFromSettings } from "./lib/cache.mjs";
import { getSettings } from "./lib/config.mjs";
import { errorResponse, jsonResponse } from "./lib/http.mjs";

export async function handler() {
  try {
    const settings = getSettings();
    const cache = createCacheFromSettings(settings);
    const count = await cache.count();

    return jsonResponse(200, {
      status: "ok",
      runtime: "netlify-functions",
      byok_required: !Boolean(settings.apifyApiToken),
      server_token_configured: Boolean(settings.apifyApiToken),
      database_backend: cache.backendName,
      max_urls_per_run: settings.maxUrlsPerRun,
      max_total_charge_usd: settings.maxTotalChargeUsd,
      cache_ttl_days: settings.cacheTtlDays,
      cached_profiles_count: count,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
