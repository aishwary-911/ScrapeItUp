/**
 * Shared HTTP response, CORS, CSRF, prototype-pollution, and safe error helpers.
 */

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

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
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Admin-Secret, X-Session-Slot",
    Vary: "Origin",
  };
}

/**
 * Block cross-origin CSRF attempts via Origin, Referer, and Fetch Metadata headers.
 */
export function assertSameOriginOrAllowed(event, settings) {
  const method = (event?.httpMethod || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return;
  }

  const fetchSite = getHeader(event, "sec-fetch-site").toLowerCase();
  const origin = getHeader(event, "origin");

  if (fetchSite === "cross-site" && (!origin || !settings?.allowedOrigins?.includes(origin))) {
    throw new HttpError(403, "Forbidden: cross-site request rejected.");
  }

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

export function jsonResponse(
  statusCode,
  payload,
  event = null,
  settings = null,
  extraHeaders = {},
  multiValueHeaders = null
) {
  const res = {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      ...(event && settings ? buildCorsHeaders(event, settings) : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
  };
  if (multiValueHeaders && Object.keys(multiValueHeaders).length > 0) {
    res.multiValueHeaders = multiValueHeaders;
  }
  return res;
}

export function csvResponse(csvText, filename = "linkedin_profiles.csv", event = null, settings = null) {
  const safeName = String(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
  return {
    statusCode: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeName}"`,
      "Cache-Control": "no-store",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      ...(event && settings ? buildCorsHeaders(event, settings) : {}),
    },
    body: "\uFEFF" + csvText,
  };
}

export function xlsxResponse(buffer, filename = "linkedin_profiles.xlsx", event = null, settings = null) {
  const safeName = String(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
  return {
    statusCode: 200,
    isBase64Encoded: true,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${safeName}"`,
      "Cache-Control": "no-store",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      ...(event && settings ? buildCorsHeaders(event, settings) : {}),
    },
    body: buffer.toString("base64"),
  };
}

function assertNoForbiddenKeysAndDepth(value, depth = 0) {
  if (depth > 16) {
    throw new HttpError(400, "JSON nesting depth limit exceeded.");
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoForbiddenKeysAndDepth(item, depth + 1);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const key of Object.getOwnPropertyNames(value)) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new HttpError(400, "Forbidden property key in JSON payload.");
      }
      assertNoForbiddenKeysAndDepth(value[key], depth + 1);
    }
  }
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
    parsed = JSON.parse(raw, (key, val) => {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new HttpError(400, "Forbidden property key in JSON payload.");
      }
      return val;
    });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, "Invalid JSON request body.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "JSON body must be an object.");
  }
  assertNoForbiddenKeysAndDepth(parsed);
  return parsed;
}

function sanitizeLogMessage(msg) {
  return String(msg || "")
    .replace(/apify_api_[A-Za-z0-9_-]+/g, "apify_api_[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._-]{12,}/gi, "Bearer [REDACTED]")
    .replace(/sb_secret_[A-Za-z0-9_-]+/g, "sb_secret_[REDACTED]")
    .replace(/eyJ[A-Za-z0-9_.-]{15,}/g, "[JWT_REDACTED]")
    .slice(0, 300);
}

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

  // Log safe diagnostic details server-side for Netlify Function Logs (never exposed to browser).
  console.error("[ScrapeItUp API Error]", {
    name: err?.name || "Error",
    code: err?.code || null,
    message: sanitizeLogMessage(err?.message),
  });

  // Safe, non-secret setup diagnostics when database schema or connection is misconfigured
  const code = String(err?.code || "");
  if (code === "PGRST205" || code === "42P01") {
    return jsonResponse(
      503,
      { detail: "Database setup incomplete: run supabase/schema.sql in Supabase SQL Editor." },
      event,
      settings
    );
  }
  if (code === "42501") {
    return jsonResponse(
      503,
      { detail: "Database permission denied: verify SUPABASE_SERVICE_ROLE_KEY in Netlify." },
      event,
      settings
    );
  }
  if (code === "ENETUNREACH" || code === "ECONNREFUSED" || code === "ENOTFOUND") {
    return jsonResponse(
      503,
      { detail: "Database unreachable: verify SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Netlify." },
      event,
      settings
    );
  }

  return jsonResponse(
    500,
    { detail: "Internal server error. Please try again later." },
    event,
    settings
  );
}
