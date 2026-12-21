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
  xlsxResponse,
} from "./lib/http.mjs";
import { enforceRateLimit } from "./lib/rateLimit.mjs";
import { profilesToXlsxBuffer } from "./lib/xlsx.mjs";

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

    const body = parseJsonBody(event, 1_500_000);
    if (!Array.isArray(body.profiles) || body.profiles.length === 0) {
      throw new HttpError(400, "profiles array is required.");
    }
    if (body.profiles.length > settings.maxExportRows) {
      throw new HttpError(
        400,
        `Too many profiles in export (max ${settings.maxExportRows}).`
      );
    }

    const format = String(body.format || event.queryStringParameters?.format || "csv").toLowerCase();
    const metadataByUrl =
      body.input_metadata && typeof body.input_metadata === "object"
        ? body.input_metadata
        : {};

    if (format === "xlsx") {
      const buffer = profilesToXlsxBuffer(body.profiles, metadataByUrl);
      return xlsxResponse(buffer, "linkedin_profiles.xlsx", event, settings);
    }

    const csvText = profilesToCsvString(body.profiles, metadataByUrl);
    return csvResponse(csvText, "linkedin_profiles.csv", event, settings);
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
