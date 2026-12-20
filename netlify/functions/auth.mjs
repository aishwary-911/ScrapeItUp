import crypto from "node:crypto";

import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  getSessionUser,
  hashPassword,
  normalizeEmail,
  signSessionToken,
  verifyPassword,
} from "./lib/auth.mjs";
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

const DUMMY_HASH =
  "scrypt$16384$8$1$00000000000000000000000000000000$" + "0".repeat(128);

export async function handler(event) {
  const settings = getSettings();
  if (event.httpMethod === "OPTIONS") {
    return handlePreflight(event, settings);
  }

  try {
    assertSameOriginOrAllowed(event, settings);
    const params = event.queryStringParameters || {};
    const action = String(params.action || "").trim().toLowerCase();

    if (event.httpMethod === "GET" && (action === "me" || !action)) {
      const user = getSessionUser(event, settings);
      return jsonResponse(
        200,
        { authenticated: Boolean(user), user: user || null },
        event,
        settings
      );
    }

    if (event.httpMethod !== "POST") {
      return jsonResponse(405, { detail: "Method not allowed" }, event, settings);
    }

    const store = createStoreFromSettings(settings);

    if (action === "logout") {
      return jsonResponse(
        200,
        { authenticated: false, user: null },
        event,
        settings,
        { "Set-Cookie": buildClearSessionCookieHeader(event, settings) }
      );
    }

    const body = parseJsonBody(event);

    if (action === "register") {
      if (process.env.DISABLE_REGISTRATION === "true") {
        throw new HttpError(403, "Public registration is disabled.");
      }
      await enforceRateLimit({
        store,
        event,
        bucket: "auth-register",
        limit: 5,
        windowSec: settings.rateLimitWindowSec,
      });

      const email = normalizeEmail(body.email);
      const passwordHash = await hashPassword(body.password);
      // Never accept role from client input; always assign "user".
      const created = await store.createUser({
        id: crypto.randomUUID(),
        email,
        passwordHash,
        role: "user",
      });

      const safeUser = { id: created.id, email: created.email, role: "user" };
      const token = signSessionToken(safeUser, settings);
      return jsonResponse(
        201,
        { authenticated: true, user: safeUser },
        event,
        settings,
        { "Set-Cookie": buildSessionCookieHeader(token, event, settings) }
      );
    }

    if (action === "login") {
      await enforceRateLimit({
        store,
        event,
        bucket: "auth-login",
        limit: 10,
        windowSec: settings.rateLimitWindowSec,
      });

      const email = normalizeEmail(body.email);
      const password = String(body.password || "");
      const user = await store.findUserByEmail(email);

      if (!user) {
        // Equalize timing when user does not exist.
        await verifyPassword(password || "dummy-password", DUMMY_HASH);
        throw new HttpError(401, "Invalid email or password.");
      }

      const ok = await verifyPassword(password, user.password_hash);
      if (!ok) {
        throw new HttpError(401, "Invalid email or password.");
      }

      const safeUser = {
        id: user.id,
        email: user.email,
        role: user.role === "admin" ? "admin" : "user",
      };
      const token = signSessionToken(safeUser, settings);
      return jsonResponse(
        200,
        { authenticated: true, user: safeUser },
        event,
        settings,
        { "Set-Cookie": buildSessionCookieHeader(token, event, settings) }
      );
    }

    throw new HttpError(400, "Unknown auth action.");
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
