import { requireAuth } from "./lib/auth.mjs";
import { createStoreFromSettings } from "./lib/cache.mjs";
import { getSettings } from "./lib/config.mjs";
import {
  assertSameOriginOrAllowed,
  errorResponse,
  handlePreflight,
  HttpError,
  jsonResponse,
  parseJsonBody,
} from "./lib/http.mjs";
import { enforceRateLimit } from "./lib/rateLimit.mjs";
import {
  extractStructuredInputRows,
  readCsvText,
  readXlsxBuffer,
} from "./lib/xlsx-reader.mjs";

const MAX_UPLOAD_BYTES = 4_200_000; // Fits safely inside Netlify's 6 MB base64 JSON Lambda limit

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
      bucket: "parse-upload",
      limit: 30,
      windowSec: settings.rateLimitWindowSec,
      subject: user.id,
    });

    // Base64 of 4.2 MB is ~5.6 MB, fitting safely inside Netlify's 6 MB Lambda payload limit
    const body = parseJsonBody(event, 5_900_000);
    const filename = String(body.filename || "").trim().toLowerCase();
    const contentBase64 = String(body.content_base64 || "").trim();

    if (!contentBase64) {
      throw new HttpError(400, "No file content received.");
    }

    const buffer = Buffer.from(contentBase64, "base64");
    if (buffer.length === 0) {
      throw new HttpError(400, "Uploaded file is empty.");
    }
    if (buffer.length > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, "File exceeds Netlify's 4.2 MB upload payload limit.");
    }

    let matrix;
    if (filename.endsWith(".xlsx")) {
      if (
        buffer.length < 4 ||
        buffer[0] !== 0x50 ||
        buffer[1] !== 0x4b ||
        buffer[2] !== 0x03 ||
        buffer[3] !== 0x04
      ) {
        throw new HttpError(400, "Uploaded .xlsx file is not a valid spreadsheet archive.");
      }
      matrix = readXlsxBuffer(buffer);
    } else if (filename.endsWith(".csv") || filename.endsWith(".txt")) {
      if (buffer.includes(0x00)) {
        throw new HttpError(400, "Uploaded .csv file contains invalid binary data.");
      }
      matrix = readCsvText(buffer.toString("utf8"));
    } else {
      throw new HttpError(400, "Only .xlsx and .csv files are supported.");
    }

    const result = extractStructuredInputRows(matrix);
    return jsonResponse(200, result, event, settings);
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
