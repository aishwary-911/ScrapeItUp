import crypto from "node:crypto";

import { HttpError } from "./http.mjs";

const SESSION_TTL_SEC = 7 * 24 * 60 * 60;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

function scryptAsync(password, salt, keylen, options) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export function normalizeEmail(rawEmail) {
  const normalized = String(rawEmail || "")
    .normalize("NFKC")
    .trim()
    .toLowerCase();

  if (!normalized || normalized.length > 254) {
    throw new HttpError(400, "Enter a valid email address.");
  }

  // Linear-time split check (avoids ReDoS)
  const parts = normalized.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1] || !parts[1].includes(".")) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  if (/[\s<>()[\]\\,;:]/.test(normalized)) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  return normalized;
}

export function validatePassword(rawPassword, email = "") {
  const password = String(rawPassword || "");
  if (password.length < 10) {
    throw new HttpError(400, "Password must be at least 10 characters long.");
  }
  if (password.length > 128) {
    throw new HttpError(400, "Password must be 128 characters or fewer.");
  }
  if (new Set(password).size < 4) {
    throw new HttpError(400, "Password is too repetitive. Mix more unique characters.");
  }
  if (email) {
    const localPart = email.split("@")[0];
    if (localPart && localPart.length >= 4 && password.toLowerCase().includes(localPart)) {
      throw new HttpError(400, "Password cannot contain your email address.");
    }
  }
  return password;
}

export async function hashPassword(rawPassword, email = "") {
  const password = validatePassword(rawPassword, email);
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export async function verifyPassword(rawPassword, storedHash) {
  if (!rawPassword || typeof storedHash !== "string") return false;
  const parts = storedHash.trim().split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;

  const N = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  const salt = Buffer.from(parts[4], "hex");
  const expected = Buffer.from(parts[5], "hex");
  if (!N || !r || !p || salt.length === 0 || expected.length === 0) return false;

  const derived = await scryptAsync(String(rawPassword), salt, expected.length, { N, r, p });
  return crypto.timingSafeEqual(derived, expected);
}

function assertSigningSecret(settings) {
  if (!settings.authSigningSecret || settings.authSigningSecret.length < 32) {
    throw new HttpError(
      503,
      "Server authentication is not configured (AUTH_SIGNING_SECRET missing or too short)."
    );
  }
  return settings.authSigningSecret;
}

function b64urlEncode(input) {
  return Buffer.from(input).toString("base64url");
}

function b64urlDecode(str) {
  return Buffer.from(str, "base64url").toString("utf8");
}

export function signSessionToken(user, settings) {
  const secret = assertSigningSecret(settings);
  const nowSec = Math.floor(Date.now() / 1000);
  const header = b64urlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64urlEncode(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      role: user.role || "user",
      iat: nowSec,
      exp: nowSec + SESSION_TTL_SEC,
    })
  );
  const signingInput = `${header}.${payload}`;
  const sig = crypto.createHmac("sha256", secret).update(signingInput).digest("base64url");
  return `${signingInput}.${sig}`;
}

export function verifySessionToken(token, settings) {
  if (!token || typeof token !== "string") return null;
  const secret = settings.authSigningSecret;
  if (!secret || secret.length < 32) return null;

  const segments = token.split(".");
  if (segments.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = segments;
  let header;
  let payload;
  try {
    header = JSON.parse(b64urlDecode(headerB64));
    payload = JSON.parse(b64urlDecode(payloadB64));
  } catch {
    return null;
  }

  // Pin exact expected algorithm to block alg=none or algorithm-confusion attacks.
  if (header?.alg !== "HS256" || header?.typ !== "JWT") return null;

  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest();

  let actualSig;
  try {
    actualSig = Buffer.from(sigB64, "base64url");
  } catch {
    return null;
  }
  if (actualSig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(actualSig, expectedSig)) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload?.sub || typeof payload.exp !== "number" || payload.exp <= nowSec) {
    return null;
  }

  return {
    id: String(payload.sub),
    email: String(payload.email || ""),
    role: payload.role === "admin" ? "admin" : "user",
    iat: typeof payload.iat === "number" ? payload.iat : 0,
  };
}

function isHttpsRequest(event, settings) {
  if (settings.isProd) return true;
  const proto =
    event?.headers?.["x-forwarded-proto"] || event?.headers?.["X-Forwarded-Proto"] || "";
  return String(proto).toLowerCase() === "https";
}

function cookieNameForSlot(slot, event, settings) {
  const https = isHttpsRequest(event, settings);
  if (slot === "admin") return https ? "__Host-scrapeitup_admin" : "scrapeitup_admin";
  if (slot === "user") return https ? "__Host-scrapeitup_user" : "scrapeitup_user";
  if (slot === "default") return https ? "__Host-scrapeitup_default" : "scrapeitup_default";
  return https ? "__Host-scrapeitup_session" : "scrapeitup_session";
}

export function getRequestedSessionSlot(event) {
  const raw =
    event?.headers?.["x-session-slot"] || event?.headers?.["X-Session-Slot"] || "";
  const clean = String(raw).trim().toLowerCase();
  return clean === "admin" || clean === "user" || clean === "signed_out" ? clean : "";
}

export function parseCookies(event) {
  const raw = event?.headers?.cookie || event?.headers?.Cookie || "";
  const map = {};
  for (const pair of raw.split(";")) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) {
      try {
        map[key] = decodeURIComponent(val);
      } catch {
        map[key] = val;
      }
    }
  }
  return map;
}

export function buildLoginSetCookies(token, event, settings, role = "user") {
  const slot = role === "admin" ? "admin" : "user";
  const secure = isHttpsRequest(event, settings) ? "; Secure" : "";
  const sessionName = cookieNameForSlot(slot, event, settings);
  const defaultName = cookieNameForSlot("default", event, settings);
  return [
    `${sessionName}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_SEC}${secure}`,
    `${defaultName}=${slot}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_SEC}${secure}`,
  ];
}

export function buildLogoutSetCookies(event, settings, slot = "") {
  const secure = isHttpsRequest(event, settings) ? "; Secure" : "";
  const clear = (name) => `${name}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`;
  const cookies = [
    clear(cookieNameForSlot("default", event, settings)),
    clear(cookieNameForSlot("legacy", event, settings)),
    clear("scrapeitup_session"),
    clear("__Host-scrapeitup_session"),
  ];
  if (slot === "admin") {
    cookies.unshift(clear(cookieNameForSlot("admin", event, settings)));
  } else if (slot === "user") {
    cookies.unshift(clear(cookieNameForSlot("user", event, settings)));
  } else {
    cookies.unshift(
      clear(cookieNameForSlot("admin", event, settings)),
      clear(cookieNameForSlot("user", event, settings))
    );
  }
  return [...new Set(cookies)];
}

export function buildSessionCookieHeader(token, event, settings, role = "user") {
  return buildLoginSetCookies(token, event, settings, role)[0];
}

export function buildClearSessionCookieHeader(event, settings, slot = "") {
  return buildLogoutSetCookies(event, settings, slot)[0];
}

export function getSessionUser(event, settings) {
  const cookies = parseCookies(event);
  const requestedSlot = getRequestedSessionSlot(event);

  if (requestedSlot === "signed_out") {
    return null;
  }

  const adminToken = cookies["__Host-scrapeitup_admin"] || cookies["scrapeitup_admin"] || "";
  const userToken = cookies["__Host-scrapeitup_user"] || cookies["scrapeitup_user"] || "";
  const defaultSlot = cookies["__Host-scrapeitup_default"] || cookies["scrapeitup_default"] || "";
  const legacyToken = cookies["__Host-scrapeitup_session"] || cookies["scrapeitup_session"] || "";

  if (requestedSlot === "admin") {
    const adminUser = verifySessionToken(adminToken, settings);
    if (adminUser && adminUser.role === "admin") return adminUser;
    const legacy = verifySessionToken(legacyToken, settings);
    return legacy && legacy.role === "admin" ? legacy : null;
  }

  if (requestedSlot === "user") {
    const regularUser = verifySessionToken(userToken, settings);
    if (regularUser) return regularUser;
    const legacy = verifySessionToken(legacyToken, settings);
    return legacy && legacy.role !== "admin" ? legacy : null;
  }

  // Brand-new tab or client without X-Session-Slot header:
  // Respect default slot cookie (cleared on Sign Out so new tabs stay logged out).
  if (defaultSlot === "admin") {
    const u = verifySessionToken(adminToken, settings);
    if (u && u.role === "admin") return u;
  } else if (defaultSlot === "user") {
    const u = verifySessionToken(userToken, settings);
    if (u) return u;
  }

  // Legacy single-cookie fallback (only if neither role cookie or if legacy token set directly)
  const legacy = verifySessionToken(legacyToken, settings);
  return legacy || null;
}

export function requireAuth(event, settings) {
  const user = getSessionUser(event, settings);
  if (!user) {
    throw new HttpError(401, "Authentication required. Please sign in first.");
  }
  return user;
}

export function requireAdmin(event, settings, user) {
  if (user?.role === "admin") {
    return true;
  }

  const secret = settings.adminCacheSecret;
  const provided =
    event?.headers?.["x-admin-secret"] || event?.headers?.["X-Admin-Secret"] || "";

  if (secret && provided) {
    const a = Buffer.from(secret, "utf8");
    const b = Buffer.from(String(provided), "utf8");
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
  }

  throw new HttpError(403, "Forbidden: admin privileges required.");
}
