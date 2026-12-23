import crypto from "node:crypto";

import {
  buildLoginSetCookies,
  buildLogoutSetCookies,
  getRequestedSessionSlot,
  getSessionUser,
  hashPassword,
  normalizeEmail,
  requireAdmin,
  signSessionToken,
  verifyPassword,
} from "./lib/auth.mjs";
import { buildQuotaContext } from "./lib/scraper.mjs";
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
import { enforceRateLimit, resetRateLimit } from "./lib/rateLimit.mjs";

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
      const requestedSlot = getRequestedSessionSlot(event);
      const current = getSessionUser(event, settings);
      const slotToClear =
        requestedSlot === "admin" || requestedSlot === "user"
          ? requestedSlot
          : current?.role === "admin"
            ? "admin"
            : current?.role === "user"
              ? "user"
              : "";
      return jsonResponse(
        200,
        { authenticated: false, user: null },
        event,
        settings,
        {},
        { "Set-Cookie": buildLogoutSetCookies(event, settings, slotToClear) }
      );
    }

    const body = parseJsonBody(event);

    if (action === "register") {
      await enforceRateLimit({
        store,
        event,
        bucket: "auth-register",
        limit: 10,
        windowSec: settings.rateLimitWindowSec,
      });

      // Invite-only: public self-signup is disabled; only an admin with X-Admin-Secret may provision users.
      try {
        requireAdmin(event, settings, null);
      } catch {
        throw new HttpError(
          403,
          "Public registration is disabled. Only pre-approved accounts can sign in."
        );
      }

      const email = normalizeEmail(body.email);
      const passwordHash = await hashPassword(body.password, email);
      const role = body.role === "admin" ? "admin" : "user";

      const created = await store.createUser({
        id: crypto.randomUUID(),
        email,
        passwordHash,
        role,
      });

      const safeUser = { id: created.id, email: created.email, role };
      return jsonResponse(201, { created: true, user: safeUser }, event, settings);
    }

    if (action === "login") {
      const email = normalizeEmail(body.email);
      const password = String(body.password || "");
      if (!password) {
        throw new HttpError(400, "Enter your password.");
      }

      await enforceRateLimit({
        store,
        event,
        bucket: "auth-login",
        limit: 15,
        windowSec: settings.rateLimitWindowSec,
      });

      await enforceRateLimit({
        store,
        event,
        bucket: "auth-login-acct",
        limit: 10,
        windowSec: settings.rateLimitWindowSec,
        subject: email,
      });

      const user = await store.findUserByEmail(email);

      if (!user) {
        // Equalize timing when user does not exist.
        await verifyPassword(password, DUMMY_HASH);
        throw new HttpError(401, "Invalid email or password.");
      }

      const ok = await verifyPassword(password, user.password_hash);
      if (!ok) {
        throw new HttpError(401, "Invalid email or password.");
      }

      // Reset failed-login counters on successful authentication.
      await resetRateLimit({ store, event, bucket: "auth-login" });
      await resetRateLimit({ store, event, bucket: "auth-login-acct", subject: email });

      const safeUser = {
        id: user.id,
        email: user.email,
        role: user.role === "admin" ? "admin" : "user",
      };
      const token = signSessionToken(safeUser, settings);
      const cachedCount = await store.countUserProfiles(safeUser.id);
      const quota = await buildQuotaContext(store, safeUser.role);
      return jsonResponse(
        200,
        {
          authenticated: true,
          user: safeUser,
          cached_profiles_count: cachedCount,
          ...quota,
        },
        event,
        settings,
        {},
        { "Set-Cookie": buildLoginSetCookies(token, event, settings, safeUser.role) }
      );
    }

    throw new HttpError(400, "Unknown auth action.");
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
