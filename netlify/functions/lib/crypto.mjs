import crypto from "node:crypto";

import { HttpError } from "./http.mjs";

const KEY_INFO = Buffer.from("scrapeitup-apikey-encryption-v2", "utf8");
const KEY_SALT = Buffer.from("scrapeitup-v2-salt", "utf8");

function deriveEncryptionKey(settings) {
  const dedicated = (settings?.apiKeyEncryptionSecret || "").trim();
  const baseSecret = dedicated.length >= 32 ? dedicated : (settings?.authSigningSecret || "").trim();

  if (!baseSecret || baseSecret.length < 32) {
    throw new HttpError(
      503,
      "Server encryption secret is not configured. Set API_KEY_ENCRYPTION_SECRET or AUTH_SIGNING_SECRET."
    );
  }

  return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(baseSecret, "utf8"), KEY_SALT, KEY_INFO, 32));
}

/**
 * Encrypt an API key with AES-256-GCM. Format: v1:<iv_b64url>:<tag_b64url>:<ciphertext_b64url>
 */
export function encryptSecret(plaintext, settings) {
  const raw = String(plaintext || "").trim();
  if (!raw) {
    throw new HttpError(400, "API key cannot be empty.");
  }
  const key = deriveEncryptionKey(settings);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(raw, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${ct.toString("base64url")}`;
}

/**
 * Decrypt an AES-256-GCM encrypted API key.
 */
export function decryptSecret(payload, settings) {
  if (!payload || typeof payload !== "string") {
    throw new HttpError(500, "Stored credential is invalid.");
  }
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new HttpError(500, "Stored credential format is unsupported.");
  }
  const key = deriveEncryptionKey(settings);
  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const ct = Buffer.from(parts[3], "base64url");

  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    throw new HttpError(
      500,
      "Unable to decrypt stored API key. Verify API_KEY_ENCRYPTION_SECRET / AUTH_SIGNING_SECRET."
    );
  }
}

/**
 * Return a safe non-reversible masked preview for display in the Admin UI.
 */
export function maskApiKey(rawKey) {
  const clean = String(rawKey || "").trim();
  if (!clean) return "••••";
  if (clean.length <= 8) {
    return `••••${clean.slice(-2)}`;
  }
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

/**
 * Current UTC calendar month key (YYYY-MM) used for automatic monthly usage rollover.
 */
export function currentMonthUtc(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

/**
 * Current UTC date (YYYY-MM-DD) used as the default Admin reference starting date.
 */
export function currentDateUtc(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
