import { getSessionUser } from "./lib/auth.mjs";
import { createStoreFromSettings } from "./lib/cache.mjs";
import { getSettings } from "./lib/config.mjs";
import { errorResponse, handlePreflight, jsonResponse } from "./lib/http.mjs";

export async function handler(event) {
  const settings = getSettings();
  if (event?.httpMethod === "OPTIONS") {
    return handlePreflight(event, settings);
  }

  try {
    const user = getSessionUser(event, settings);
    let databaseBackend = "none";
    let cachedCount = 0;

    try {
      const store = createStoreFromSettings(settings);
      databaseBackend = store.backendName;
      if (user) {
        cachedCount = await store.countUserProfiles(user.id);
      }
    } catch {
      databaseBackend = "unconfigured";
    }

    return jsonResponse(
      200,
      {
        status: "ok",
        runtime: "netlify-functions",
        authenticated: Boolean(user),
        user: user || null,
        byok_required: !Boolean(settings.apifyApiToken),
        server_token_configured: Boolean(settings.apifyApiToken),
        database_backend: databaseBackend,
        max_urls_per_run: settings.maxUrlsPerRun,
        max_total_charge_usd: settings.maxTotalChargeUsd,
        cache_ttl_days: settings.cacheTtlDays,
        cached_profiles_count: cachedCount,
      },
      event,
      settings
    );
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
