/**
 * Shared HTTP response and request-parsing helpers for Netlify Functions.
 */

export function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
    body: JSON.stringify(payload),
  };
}

export function csvResponse(csvText, filename = "linkedin_profiles.csv") {
  // Prepend UTF-8 BOM so Excel renders accents and emojis cleanly.
  const body = "\uFEFF" + csvText;
  return {
    statusCode: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
    body,
  };
}

export function parseJsonBody(event) {
  if (!event || !event.body) {
    return {};
  }
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf-8")
    : event.body;
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Invalid JSON request body.");
  }
}

export class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function errorResponse(err) {
  if (err instanceof HttpError) {
    return jsonResponse(err.statusCode, { detail: err.message });
  }
  const statusCode =
    typeof err?.statusCode === "number" && err.statusCode >= 400 && err.statusCode < 600
      ? err.statusCode
      : 500;
  return jsonResponse(statusCode, {
    detail: err?.message || "Unexpected server error.",
  });
}
