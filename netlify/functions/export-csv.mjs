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
import { normalizeLinkedinUrl } from "./lib/url.mjs";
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
      const userSaved = await store.listUserProfiles(user.id);
      const savedByUrl = new Map(userSaved.map((r) => [r.normalized_url, r]));

      for (const raw of body.urls) {
        const { normalizedUrl, slug } = normalizeLinkedinUrl(raw);
        const hit =
          savedByUrl.get(normalizedUrl) ||
          (await store.getCachedProfile(normalizedUrl, Math.max(settings.cacheTtlDays, 365)));
        exportRecords.push(
          hit || {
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
    const metadataByUrl =
      body.input_metadata && typeof body.input_metadata === "object"
        ? body.input_metadata
        : {};

    if (format === "xlsx") {
      const buffer = profilesToXlsxBuffer(exportRecords, metadataByUrl);
      return xlsxResponse(buffer, "linkedin_profiles.xlsx", event, settings);
    }

    const csvText = profilesToCsvString(exportRecords, metadataByUrl);
    return csvResponse(csvText, "linkedin_profiles.csv", event, settings);
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
