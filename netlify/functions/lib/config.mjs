/**
 * Runtime configuration loaded from Netlify / Node environment variables.
 */
export function getSettings() {
  const ttlRaw = Number.parseInt(process.env.CACHE_TTL_DAYS || "30", 10);
  const maxUrlsRaw = Number.parseInt(process.env.MAX_URLS_PER_RUN || "10", 10);
  const maxChargeRaw = Number.parseFloat(process.env.MAX_TOTAL_CHARGE_USD || "0.50");

  return {
    apifyApiToken: (process.env.APIFY_API_TOKEN || "").trim(),
    contactCompassToken: (process.env.CONTACT_COMPASS_TOKEN || "").trim(),
    supabaseUrl: (process.env.SUPABASE_URL || "").trim(),
    supabaseServiceRoleKey: (
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_KEY ||
      ""
    ).trim(),
    databaseUrl: (process.env.DATABASE_URL || "").trim(),
    cacheTtlDays: Number.isFinite(ttlRaw) && ttlRaw >= 1 ? ttlRaw : 30,
    maxUrlsPerRun: Number.isFinite(maxUrlsRaw) && maxUrlsRaw >= 1 ? maxUrlsRaw : 10,
    maxTotalChargeUsd:
      Number.isFinite(maxChargeRaw) && maxChargeRaw >= 0.01 ? maxChargeRaw : 0.5,
  };
}
