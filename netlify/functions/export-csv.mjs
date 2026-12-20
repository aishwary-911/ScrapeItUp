import { requireAuth } from "./lib/auth.mjs";
import { createStoreFromSettings } from "./lib/cache.mjs";
import { getSettings } from "./lib/config.mjs";
import { profilesToCsvString } from "./lib/csv.mjs";
import {
  assertSameOriginOrAllowed,
  csvResponse,
  errorResponse,
  handlePreflight,
  HttpError,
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
    requireAuth(event, settings);
    const store = createStoreFromSettings(settings);

    await enforceRateLimit({
      store,
      event,
      bucket: "export-csv",
      limit: 30,
      windowSec: settings.rateLimitWindowSec,
    });

    const body = parseJsonBody(event, 1_000_000);
    if (!Array.isArray(body.profiles) || body.profiles.length === 0) {
      throw new HttpError(400, "profiles array is required.");
    }
    if (body.profiles.length > settings.maxExportRows) {
      throw new HttpError(
        400,
        `Too many profiles in export (max ${settings.maxExportRows}).`
      );
    }

    const csvText = profilesToCsvString(body.profiles);
    return csvResponse(csvText, "linkedin_profiles.csv", event, settings);
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
