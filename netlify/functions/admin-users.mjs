import crypto from "node:crypto";

import { hashPassword, normalizeEmail, requireAdmin, requireAuth } from "./lib/auth.mjs";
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

export async function handler(event) {
  const settings = getSettings();
  if (event.httpMethod === "OPTIONS") {
    return handlePreflight(event, settings);
  }

  try {
    assertSameOriginOrAllowed(event, settings);
    const currentUser = requireAuth(event, settings);
    requireAdmin(event, settings, currentUser);

    const store = createStoreFromSettings(settings);

    await enforceRateLimit({
      store,
      event,
      bucket: "admin-users",
      limit: 60,
      windowSec: settings.rateLimitWindowSec,
      subject: currentUser.id,
    });

    if (event.httpMethod === "GET") {
      const users = await store.listUsersAdmin();
      return jsonResponse(200, { users }, event, settings);
    }

    if (event.httpMethod === "POST") {
      const body = parseJsonBody(event);
      const email = normalizeEmail(body.email);
      const passwordHash = await hashPassword(body.password, email);
      const role = body.role === "admin" ? "admin" : "user";

      const saved = await store.upsertUserAdmin({
        id: crypto.randomUUID(),
        email,
        passwordHash,
        role,
      });
      const users = await store.listUsersAdmin();
      return jsonResponse(201, { user: saved, users }, event, settings);
    }

    if (event.httpMethod === "DELETE") {
      const id = String(event.queryStringParameters?.id || "").trim();
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new HttpError(400, "Valid user id query parameter is required.");
      if (id === currentUser.id) {
        throw new HttpError(409, "You cannot delete your own signed-in admin account.");
      }
      const deleted = await store.deleteUserAdmin(id);
      if (!deleted) throw new HttpError(404, "User not found.");
      const users = await store.listUsersAdmin();
      return jsonResponse(200, { deleted: true, users }, event, settings);
    }

    return jsonResponse(405, { detail: "Method not allowed" }, event, settings);
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
