import crypto from "node:crypto";
import { HttpError } from "./http.mjs";

/**
 * Extract client IP using Netlify's trusted edge header first (never trusting spoofable X-Forwarded-For).
 */
export function getClientIp(event) {
  const headers = event?.headers || {};
  const trusted =
    headers["x-nf-client-connection-ip"] ||
    headers["X-Nf-Client-Connection-Ip"] ||
    headers["client-ip"] ||
    headers["Client-Ip"];

  if (typeof trusted === "string" && trusted.trim()) {
    return trusted.trim().slice(0, 64);
  }
  return "127.0.0.1";
}

export async function enforceRateLimit({
  store,
  event,
  bucket,
  limit,
  windowSec,
  subject = "",
}) {
  const identifier = subject
    ? crypto.createHash("sha256").update(subject).digest("hex").slice(0, 24)
    : getClientIp(event);
  const key = `${bucket}:${identifier}`;
  const result = await store.consumeRateLimit(key, limit, windowSec);
  if (!result.allowed) {
    throw new HttpError(
      429,
      `Too many requests. Please retry in ${result.retryAfterSec} seconds.`,
      { "Retry-After": String(result.retryAfterSec) }
    );
  }
}

export async function resetRateLimit({ store, event, bucket, subject = "" }) {
  if (typeof store?.resetRateLimit !== "function") return;
  const identifier = subject
    ? crypto.createHash("sha256").update(subject).digest("hex").slice(0, 24)
    : getClientIp(event);
  await store.resetRateLimit(`${bucket}:${identifier}`);
}
