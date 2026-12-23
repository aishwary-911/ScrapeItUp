import crypto from "node:crypto";

import { requireAdmin, requireAuth } from "./lib/auth.mjs";
import { verifyScraperKey } from "./lib/scraper.mjs";
import { createStoreFromSettings, formatApiKeyPublic } from "./lib/cache.mjs";
import { getSettings } from "./lib/config.mjs";
import { currentDateUtc, currentMonthUtc, encryptSecret, maskApiKey } from "./lib/crypto.mjs";
import {
  assertSameOriginOrAllowed,
  errorResponse,
  handlePreflight,
  HttpError,
  jsonResponse,
  parseJsonBody,
} from "./lib/http.mjs";
import { enforceRateLimit } from "./lib/rateLimit.mjs";

function validateUsageStartDate(raw, fallback = currentDateUtc()) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const str = String(raw).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    throw new HttpError(400, "usage_start_date must be in YYYY-MM-DD format.");
  }
  const parsed = new Date(`${str}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== str) {
    throw new HttpError(400, "Enter a valid calendar date for usage_start_date.");
  }
  return str;
}

function validateMonthlyLimit(raw, fallback = 5000) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > 1_000_000) {
    throw new HttpError(400, "monthly_limit must be between 1 and 1,000,000.");
  }
  return Math.floor(n);
}

function validateNameTag(raw) {
  const name = String(raw || "").trim();
  if (!name || name.length > 80) {
    throw new HttpError(400, "Enter a name tag between 1 and 80 characters.");
  }
  return name;
}

export async function handler(event) {
  const settings = getSettings();
  if (event.httpMethod === "OPTIONS") {
    return handlePreflight(event, settings);
  }

  try {
    assertSameOriginOrAllowed(event, settings);
    const user = requireAuth(event, settings);
    requireAdmin(event, settings, user);

    const store = createStoreFromSettings(settings);

    await enforceRateLimit({
      store,
      event,
      bucket: "admin-keys",
      limit: 60,
      windowSec: settings.rateLimitWindowSec,
      subject: user.id,
    });

    if (event.httpMethod === "GET") {
      const rows = await store.listApiKeys();
      const keys = rows.map(formatApiKeyPublic);
      const active = keys.find((k) => k.is_active) || null;
      return jsonResponse(
        200,
        {
          keys,
          active_key_id: active?.id || null,
          active_key_summary: active,
          current_month: currentMonthUtc(),
          current_date: currentDateUtc(),
        },
        event,
        settings
      );
    }

    if (event.httpMethod === "POST") {
      const body = parseJsonBody(event);
      const name = validateNameTag(body.name);
      const rawKey = String(body.api_key || "").trim();
      if (!rawKey || rawKey.length < 12 || rawKey.length > 512) {
        throw new HttpError(400, "Enter a valid API key.");
      }

      const usageStartDate = validateUsageStartDate(body.usage_start_date, currentDateUtc());
      const monthlyLimit = validateMonthlyLimit(body.monthly_limit, settings.defaultKeyMonthlyLimit);

      if (body.verify === true) {
        await verifyScraperKey(rawKey);
      }

      const created = await store.createApiKey({
        id: crypto.randomUUID(),
        name,
        keyCiphertext: encryptSecret(rawKey, settings),
        maskedKey: maskApiKey(rawKey),
        usageStartDate,
        monthlyLimit,
        setActive: Boolean(body.set_active),
      });

      const all = (await store.listApiKeys()).map(formatApiKeyPublic);
      return jsonResponse(
        201,
        {
          key: formatApiKeyPublic(created),
          keys: all,
          active_key_summary: all.find((k) => k.is_active) || null,
        },
        event,
        settings
      );
    }

    if (event.httpMethod === "PATCH") {
      const body = parseJsonBody(event);
      const id = String(body.id || "").trim();
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new HttpError(400, "Valid API key id is required.");

      const patch = {};
      if (body.name !== undefined) patch.name = validateNameTag(body.name);
      if (body.usage_start_date !== undefined && String(body.usage_start_date).trim() !== "") {
        patch.usageStartDate = validateUsageStartDate(body.usage_start_date);
      }
      if (body.monthly_limit !== undefined && body.monthly_limit !== "") {
        patch.monthlyLimit = validateMonthlyLimit(body.monthly_limit, settings.defaultKeyMonthlyLimit);
      }
      if (body.api_key && String(body.api_key).trim()) {
        const rotated = String(body.api_key).trim();
        if (rotated.length < 12 || rotated.length > 512) {
          throw new HttpError(400, "Enter a valid API key.");
        }
        patch.keyCiphertext = encryptSecret(rotated, settings);
        patch.maskedKey = maskApiKey(rotated);
      }
      if (body.reset_usage === true) {
        patch.usedCount = 0;
        patch.usageMonth = currentMonthUtc();
      }

      if (Object.keys(patch).length > 0) {
        await store.updateApiKey(id, patch);
      }
      if (body.set_active === true) {
        await store.setActiveApiKey(id);
      }

      const updated = await store.getApiKeyById(id);
      if (!updated) throw new HttpError(404, "API key not found.");
      const all = (await store.listApiKeys()).map(formatApiKeyPublic);
      return jsonResponse(
        200,
        {
          key: formatApiKeyPublic(updated),
          keys: all,
          active_key_summary: all.find((k) => k.is_active) || null,
        },
        event,
        settings
      );
    }

    if (event.httpMethod === "DELETE") {
      const id = String(event.queryStringParameters?.id || "").trim();
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) {
        throw new HttpError(400, "Valid API key id query parameter is required.");
      }
      const deleted = await store.deleteApiKey(id);
      if (!deleted) throw new HttpError(404, "API key not found.");
      const all = (await store.listApiKeys()).map(formatApiKeyPublic);
      return jsonResponse(
        200,
        {
          deleted: true,
          keys: all,
          active_key_summary: all.find((k) => k.is_active) || null,
        },
        event,
        settings
      );
    }

    return jsonResponse(405, { detail: "Method not allowed" }, event, settings);
  } catch (err) {
    return errorResponse(err, event, settings);
  }
}
