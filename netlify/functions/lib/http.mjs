/**
 * Shared HTTP response, CORS, CSRF, and safe error-handling helpers for Netlify Functions.
 */

export class HttpError extends Error {
  constructor(statusCode, message, extraHeaders = {}) {
    super(message);
    this.statusCode = statusCode;
    this.extraHeaders = extraHeaders;
  }
}

function getHeader(event, name) {
  const headers = event?.headers || {};
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && typeof v === "string") {
      return v.trim();
    }
  }
  return "";
}

function isOriginAllowed(origin, event, settings) {
  if (!origin) return true;
  if (settings?.allowedOrigins?.includes(origin)) {
    return true;
  }
  const host = getHeader(event, "x-forwarded-host") || getHeader(event, "host");
  if (!host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export function buildCorsHeaders(event, settings) {
  const origin = getHeader(event, "origin");
  if (!origin || !settings?.allowedOrigins?.includes(origin)) {
    return { Vary: "Origin" };
  }
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Admin-Secret",
    Vary: "Origin",
  };
}

/**
 * Block cross-origin CSRF attempts on state-changing requests (POST, DELETE, PUT, PATCH).
 */
export function assertSameOriginOrAllowed(event, settings) {
  const method = (event?.httpMethod || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return;
  }

  const origin = getHeader(event, "origin");
  if (origin) {
    if (!isOriginAllowed(origin, event, settings)) {
      throw new HttpError(403, "Forbidden: cross-origin request rejected.");
    }
    return;
  }

  const referer = getHeader(event, "referer");
  if (referer) {
    let refOrigin = "";
    try {
      refOrigin = new URL(referer).origin;
    } catch {
      throw new HttpError(403, "Forbidden: invalid Referer header.");
    }
    if (!isOriginAllowed(refOrigin, event, settings)) {
      throw new HttpError(403, "Forbidden: cross-origin Referer rejected.");
    }
  }
}

export function handlePreflight(event, settings) {
  const origin = getHeader(event, "origin");
  if (origin && !isOriginAllowed(origin, event, settings)) {
    return jsonResponse(403, { detail: "Origin not allowed." }, event, settings);
  }
  return {
    statusCode: 204,
    headers: {
      ...buildCorsHeaders(event, settings),
      "Cache-Control": "no-store",
    },
    body: "",
  };
}

export function jsonResponse(statusCode, payload, event = null, settings = null, extraHeaders = {}) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(event && settings ? buildCorsHeaders(event, settings) : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
  };
}

export function csvResponse(csvText, filename = "linkedin_profiles.csv", event = null, settings = null) {
  const safeName = String(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
  return {
    statusCode: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeName}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(event && settings ? buildCorsHeaders(event, settings) : {}),
    },
    body: "\uFEFF" + csvText,
  };
}

export function parseJsonBody(event, maxBytes = 512_000) {
  if (!event || !event.body) {
    return {};
  }
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf-8")
    : event.body;

  if (Buffer.byteLength(raw, "utf-8") > maxBytes) {
    throw new HttpError(413, "Request payload too large.");
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Invalid JSON request body.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "JSON body must be an object.");
  }
  return parsed;
}

/**
 * Return safe client-facing error messages; never expose stack traces or DB internals.
 */
export function errorResponse(err, event = null, settings = null) {
  if (err instanceof HttpError) {
    return jsonResponse(
      err.statusCode,
      { detail: err.message },
      event,
      settings,
      err.extraHeaders || {}
    );
  }

  // Log only generic operational message server-side (never tokens or request bodies).
  console.error("[ScrapeItUp API Error]", err?.name || "Error");
  return jsonResponse(
    500,
    { detail: "Internal server error. Please try again later." },
    event,
    settings
  );
}
