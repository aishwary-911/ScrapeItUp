import { getSessionUser } from "./lib/auth.mjs";
import { buildQuotaContext } from "./lib/brightdata.mjs";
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
    const quota = await buildQuotaContext(store, user.role);

    return jsonResponse(
      200,
      {
        status: "ok",
        authenticated: true,
        user,
        max_urls_per_run: settings.maxUrlsPerRun,
        cache_ttl_days: settings.cacheTtlDays,
        cached_profiles_count: cachedCount,
        ...quota,
      },
      event,
      settings
    );
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
