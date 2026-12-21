import crypto from "node:crypto";

// Ephemeral fallback used ONLY outside production/Netlify when AUTH_SIGNING_SECRET is unset.
const DEV_EPHEMERAL_SECRET = crypto.randomBytes(32).toString("hex");

/**
 * Runtime configuration loaded from Netlify / Node environment variables.
 */
export function getSettings() {
  const ttlRaw = Number.parseInt(process.env.CACHE_TTL_DAYS || "30", 10);
  const maxUrlsRaw = Number.parseInt(process.env.MAX_URLS_PER_RUN || "10", 10);
  const maxChargeRaw = Number.parseFloat(process.env.MAX_TOTAL_CHARGE_USD || "0.50");
  const maxExportRaw = Number.parseInt(process.env.MAX_EXPORT_ROWS || "100", 10);
  const rateWindowRaw = Number.parseInt(process.env.RATE_LIMIT_WINDOW_SEC || "900", 10);

  const isProd =
    process.env.NETLIFY === "true" ||
    process.env.CONTEXT === "production" ||
    process.env.NODE_ENV === "production" ||
    Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) ||
    Boolean(process.env.LAMBDA_TASK_ROOT) ||
    Boolean(process.env.DEPLOY_ID) ||
    Boolean(process.env.SITE_ID);

  const configuredSecret = (process.env.AUTH_SIGNING_SECRET || "").trim();
  const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  return {
    isProd,
    authSigningSecret: configuredSecret || (isProd ? "" : DEV_EPHEMERAL_SECRET),
    adminCacheSecret: (process.env.ADMIN_CACHE_SECRET || "").trim(),
    apifyApiToken: (process.env.APIFY_API_TOKEN || "").trim(),
    contactCompassToken: (process.env.CONTACT_COMPASS_TOKEN || "").trim(),
    supabaseUrl: (process.env.SUPABASE_URL || "").trim(),
    supabaseServiceRoleKey: (
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_KEY ||
      ""
    ).trim(),
    databaseUrl: (process.env.DATABASE_URL || "").trim(),
    allowedOrigins,
    cacheTtlDays: Number.isFinite(ttlRaw) && ttlRaw >= 1 ? ttlRaw : 30,
    maxUrlsPerRun: Number.isFinite(maxUrlsRaw) && maxUrlsRaw >= 1 ? Math.min(maxUrlsRaw, 50) : 10,
    maxTotalChargeUsd:
      Number.isFinite(maxChargeRaw) && maxChargeRaw >= 0.01 ? maxChargeRaw : 0.5,
    maxExportRows: Number.isFinite(maxExportRaw) && maxExportRaw >= 1 ? Math.min(maxExportRaw, 500) : 100,
    rateLimitWindowSec: Number.isFinite(rateWindowRaw) && rateWindowRaw >= 10 ? rateWindowRaw : 900,
  };
}
