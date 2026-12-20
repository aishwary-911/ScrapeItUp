import { createClient } from "@supabase/supabase-js";
import pg from "pg";

const { Pool } = pg;

function ensureSslInUrl(databaseUrl) {
  if (databaseUrl.includes("sslmode=")) return databaseUrl;
  const sep = databaseUrl.includes("?") ? "&" : "?";
  return `${databaseUrl}${sep}sslmode=require`;
}

function isWithinTtl(fetchedAt, ttlDays) {
  const fetchedMs = new Date(fetchedAt).getTime();
  if (!Number.isFinite(fetchedMs)) return false;
  const cutoffMs = Date.now() - ttlDays * 24 * 60 * 60 * 1000;
  return fetchedMs >= cutoffMs;
}

class NoopCache {
  constructor() {
    this.backendName = "none";
  }
  async get() {
    return null;
  }
  async upsert(normalizedUrl, slug, data) {
    return new Date().toISOString();
  }
  async listAll() {
    return [];
  }
  async count() {
    return 0;
  }
  async delete() {
    return false;
  }
  async clear() {
    return 0;
  }
}

class SupabaseRestCache {
  constructor(url, serviceKey) {
    this.backendName = "supabase_rest";
    this.client = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async get(normalizedUrl, ttlDays) {
    const { data, error } = await this.client
      .from("profile_cache")
      .select("raw_json, fetched_at")
      .eq("normalized_url", normalizedUrl)
      .maybeSingle();

    if (error) throw new Error(`Supabase read failed: ${error.message}`);
    if (!data || !isWithinTtl(data.fetched_at, ttlDays)) return null;
    return {
      data: data.raw_json,
      fetched_at: new Date(data.fetched_at).toISOString(),
    };
  }

  async upsert(normalizedUrl, slug, rawJson) {
    const fetchedAt = new Date().toISOString();
    const { error } = await this.client.from("profile_cache").upsert(
      {
        normalized_url: normalizedUrl,
        slug,
        raw_json: rawJson,
        fetched_at: fetchedAt,
      },
      { onConflict: "normalized_url" }
    );
    if (error) throw new Error(`Supabase write failed: ${error.message}`);
    return fetchedAt;
  }

  async listAll() {
    const { data, error } = await this.client
      .from("profile_cache")
      .select("normalized_url, slug, raw_json, fetched_at")
      .order("fetched_at", { ascending: false });

    if (error) throw new Error(`Supabase list failed: ${error.message}`);
    return (data || []).map((row) => ({
      normalized_url: row.normalized_url,
      slug: row.slug,
      data: row.raw_json,
      fetched_at: new Date(row.fetched_at).toISOString(),
    }));
  }

  async count() {
    const { count, error } = await this.client
      .from("profile_cache")
      .select("*", { count: "exact", head: true });

    if (error) throw new Error(`Supabase count failed: ${error.message}`);
    return count || 0;
  }

  async delete(normalizedUrl) {
    const { data, error } = await this.client
      .from("profile_cache")
      .delete()
      .eq("normalized_url", normalizedUrl)
      .select("normalized_url");

    if (error) throw new Error(`Supabase delete failed: ${error.message}`);
    return Array.isArray(data) && data.length > 0;
  }

  async clear() {
    const { data, error } = await this.client
      .from("profile_cache")
      .delete()
      .neq("normalized_url", "")
      .select("normalized_url");

    if (error) throw new Error(`Supabase clear failed: ${error.message}`);
    return Array.isArray(data) ? data.length : 0;
  }
}

class PostgresCache {
  constructor(databaseUrl) {
    this.backendName = "supabase_postgres";
    this.pool = new Pool({
      connectionString: ensureSslInUrl(databaseUrl),
      max: 3,
      ssl: { rejectUnauthorized: false },
    });
    this.initialized = false;
  }

  async ensureTable() {
    if (this.initialized) return;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS profile_cache (
        normalized_url TEXT PRIMARY KEY,
        slug TEXT NOT NULL,
        raw_json JSONB NOT NULL,
        fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_profile_cache_slug ON profile_cache(slug);
    `);
    this.initialized = true;
  }

  async get(normalizedUrl, ttlDays) {
    await this.ensureTable();
    const res = await this.pool.query(
      "SELECT raw_json, fetched_at FROM profile_cache WHERE normalized_url = $1",
      [normalizedUrl]
    );
    const row = res.rows[0];
    if (!row || !isWithinTtl(row.fetched_at, ttlDays)) return null;
    return {
      data: row.raw_json,
      fetched_at: new Date(row.fetched_at).toISOString(),
    };
  }

  async upsert(normalizedUrl, slug, rawJson) {
    await this.ensureTable();
    const fetchedAt = new Date().toISOString();
    await this.pool.query(
      `
      INSERT INTO profile_cache (normalized_url, slug, raw_json, fetched_at)
      VALUES ($1, $2, $3::jsonb, $4::timestamptz)
      ON CONFLICT (normalized_url) DO UPDATE SET
        slug = EXCLUDED.slug,
        raw_json = EXCLUDED.raw_json,
        fetched_at = EXCLUDED.fetched_at
      `,
      [normalizedUrl, slug, JSON.stringify(rawJson), fetchedAt]
    );
    return fetchedAt;
  }

  async listAll() {
    await this.ensureTable();
    const res = await this.pool.query(
      "SELECT normalized_url, slug, raw_json, fetched_at FROM profile_cache ORDER BY fetched_at DESC"
    );
    return res.rows.map((row) => ({
      normalized_url: row.normalized_url,
      slug: row.slug,
      data: row.raw_json,
      fetched_at: new Date(row.fetched_at).toISOString(),
    }));
  }

  async count() {
    await this.ensureTable();
    const res = await this.pool.query("SELECT COUNT(*)::int AS cnt FROM profile_cache");
    return res.rows[0]?.cnt || 0;
  }

  async delete(normalizedUrl) {
    await this.ensureTable();
    const res = await this.pool.query(
      "DELETE FROM profile_cache WHERE normalized_url = $1",
      [normalizedUrl]
    );
    return (res.rowCount || 0) > 0;
  }

  async clear() {
    await this.ensureTable();
    const res = await this.pool.query("DELETE FROM profile_cache");
    return res.rowCount || 0;
  }
}

export function createCacheFromSettings(settings) {
  if (settings.supabaseUrl && settings.supabaseServiceRoleKey) {
    return new SupabaseRestCache(settings.supabaseUrl, settings.supabaseServiceRoleKey);
  }
  if (settings.databaseUrl) {
    return new PostgresCache(settings.databaseUrl);
  }
  return new NoopCache();
}
