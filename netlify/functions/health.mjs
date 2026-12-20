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

    // Do not expose internal configuration or cache counts to unauthenticated callers.
    if (!user) {
      return jsonResponse(
        200,
        {
          status: "ok",
          authenticated: false,
          user: null,
        },
        event,
        settings
      );
    }

    const store = createStoreFromSettings(settings);
    const cachedCount = await store.countUserProfiles(user.id);

    return jsonResponse(
      200,
      {
        status: "ok",
        authenticated: true,
        user,
        server_token_configured: Boolean(settings.apifyApiToken),
        max_urls_per_run: settings.maxUrlsPerRun,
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
