import { requireAuth } from "./lib/auth.mjs";
import { createStoreFromSettings } from "./lib/cache.mjs";
import { getSettings } from "./lib/config.mjs";
import { profilesToCsvStringAsync } from "./lib/csv.mjs";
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
import { normalizeLinkedinUrl } from "./lib/url.mjs";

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
    const user = requireAuth(event, settings);
    const store = createStoreFromSettings(settings);

    await enforceRateLimit({
      store,
      event,
      bucket: "export-csv",
      limit: 60,
      windowSec: settings.rateLimitWindowSec,
      subject: user.id,
    });

    const body = parseJsonBody(event, 5_000_000);
    let exportRecords = [];

    if (Array.isArray(body.urls) && body.urls.length > 0) {
      if (body.urls.length > settings.maxExportRows) {
        throw new HttpError(
          400,
          `Too many profiles in export (max ${settings.maxExportRows}).`
        );
      }
      const normalizedEntries = body.urls.map((raw) => normalizeLinkedinUrl(raw));
      const cacheMap = await store.getCachedProfilesBatch(
        normalizedEntries.map((e) => e.normalizedUrl),
        Math.max(settings.cacheTtlDays, 36500)
      );

      for (const { normalizedUrl, slug } of normalizedEntries) {
        const hit = cacheMap.get(normalizedUrl);
        exportRecords.push(
          hit
            ? { normalized_url: normalizedUrl, slug, ...hit }
            : {
                normalized_url: normalizedUrl,
                slug,
                fetched_at: new Date().toISOString(),
                data: {},
              }
        );
      }
    } else if (Array.isArray(body.profiles) && body.profiles.length > 0) {
      if (body.profiles.length > settings.maxExportRows) {
        throw new HttpError(
          400,
          `Too many profiles in export (max ${settings.maxExportRows}).`
        );
      }
      exportRecords = body.profiles;
    } else {
      throw new HttpError(400, "urls or profiles array is required.");
    }

    const format = String(body.format || event.queryStringParameters?.format || "csv").toLowerCase();
    if (format !== "csv") {
      throw new HttpError(400, "Only CSV export is supported.");
    }

    const metadataByUrl =
      body.input_metadata && typeof body.input_metadata === "object"
        ? body.input_metadata
        : {};
    const comparisonByUrl =
      body.comparison_matches && typeof body.comparison_matches === "object"
        ? body.comparison_matches
        : null;

    const requestedName = String(body.filename || "linkedin_profiles.csv").trim();
    const downloadName =
      requestedName === "compared_extracted_profiles.csv"
        ? "compared_extracted_profiles.csv"
        : "linkedin_profiles.csv";

    const csvText = await profilesToCsvStringAsync(exportRecords, metadataByUrl, comparisonByUrl);
    return csvResponse(csvText, downloadName, event, settings);
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
