import { requireAdmin, requireAuth } from "./lib/auth.mjs";
import { createStoreFromSettings } from "./lib/cache.mjs";
import { getSettings } from "./lib/config.mjs";
import { buildReportRows, profilesToCsvString } from "./lib/csv.mjs";
import {
  assertSameOriginOrAllowed,
  csvResponse,
  errorResponse,
  handlePreflight,
  jsonResponse,
  xlsxResponse,
} from "./lib/http.mjs";
import { enforceRateLimit } from "./lib/rateLimit.mjs";
import { normalizeLinkedinUrl } from "./lib/url.mjs";
import { profilesToXlsxBuffer } from "./lib/xlsx.mjs";

export async function handler(event) {
  const settings = getSettings();
  if (event.httpMethod === "OPTIONS") {
    return handlePreflight(event, settings);
  }

  try {
    assertSameOriginOrAllowed(event, settings);
    const user = requireAuth(event, settings);
    const store = createStoreFromSettings(settings);

    await enforceRateLimit({
      store,
      event,
      bucket: "cache",
      limit: 60,
      windowSec: settings.rateLimitWindowSec,
    });

    const params = event.queryStringParameters || {};
    const isAdminScope = params.scope === "all";
    if (isAdminScope) {
      requireAdmin(event, settings, user);
    }

    if (event.httpMethod === "GET") {
      const items = isAdminScope
        ? await store.listAllProfilesAdmin()
        : await store.listUserProfiles(user.id);

      if (params.format === "csv") {
        if (items.length === 0) {
          return jsonResponse(404, { detail: "No cached profiles to export." }, event, settings);
        }
        return csvResponse(
          profilesToCsvString(items),
          "linkedin_cached_profiles.csv",
          event,
          settings
        );
      }

      if (params.format === "xlsx") {
        if (items.length === 0) {
          return jsonResponse(404, { detail: "No cached profiles to export." }, event, settings);
        }
        return xlsxResponse(
          profilesToXlsxBuffer(items),
          "linkedin_cached_profiles.xlsx",
          event,
          settings
        );
      }

      const flattened = buildReportRows(items);
      return jsonResponse(
        200,
        {
          count: items.length,
          database_backend: store.backendName,
          profiles: items,
          flattened_profiles: flattened,
        },
        event,
        settings
      );
    }

    if (event.httpMethod === "DELETE") {
      if (isAdminScope) {
        const deleted = await store.clearAllProfilesAdmin();
        return jsonResponse(200, { deleted, remaining: 0 }, event, settings);
      }

      if (params.url) {
        const { normalizedUrl } = normalizeLinkedinUrl(params.url);
        const deleted = await store.deleteUserProfile(user.id, normalizedUrl);
        return jsonResponse(
          200,
          {
            deleted: deleted ? 1 : 0,
            remaining: await store.countUserProfiles(user.id),
          },
          event,
          settings
        );
      }

      const deleted = await store.clearUserProfiles(user.id);
      return jsonResponse(200, { deleted, remaining: 0 }, event, settings);
    }

    return jsonResponse(405, { detail: "Method not allowed" }, event, settings);
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
