import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";

import { HttpError } from "./http.mjs";

const { Pool } = pg;

function stripSslModeParam(databaseUrl) {
  try {
    const parsed = new URL(databaseUrl);
    parsed.searchParams.delete("sslmode");
    return parsed.toString();
  } catch {
    return databaseUrl;
  }
}

function supabaseErr(op, error) {
  const code = error?.code || "unknown";
  let hint = "";
  if (code === "PGRST205" || code === "42P01") {
    hint = " — Run supabase/schema.sql in Supabase SQL Editor.";
  } else if (code === "42501") {
    hint = " — Use SUPABASE_SERVICE_ROLE_KEY (not anon/publishable key).";
  }
  const err = new Error(`Supabase ${op} failed (${code}): ${error?.message || "unknown"}${hint}`);
  err.code = code;
  return err;
}

function isWithinTtl(fetchedAt, ttlDays) {
  const fetchedMs = new Date(fetchedAt).getTime();
  if (!Number.isFinite(fetchedMs)) return false;
  const cutoffMs = Date.now() - ttlDays * 24 * 60 * 60 * 1000;
  return fetchedMs >= cutoffMs;
}

/**
 * In-memory store used ONLY in local dev/unit tests when no database env vars are configured.
 */
export class MemoryStore {
  constructor(persistPath = "") {
    this.backendName = "memory_dev";
    this.persistPath = persistPath;
    this.usersByEmail = new Map();
    this.usersById = new Map();
    this.profiles = new Map();
    this.userLinks = new Map(); // userId -> Set<normalizedUrl>
    this.rateLimits = new Map();
    this._lastMtimeMs = 0;
    this._loadFromDisk();
  }

  _loadFromDisk() {
    if (!this.persistPath || !fs.existsSync(this.persistPath)) return;
    try {
      const stat = fs.statSync(this.persistPath);
      if (stat.mtimeMs <= this._lastMtimeMs) return;
      this._lastMtimeMs = stat.mtimeMs;
      const raw = JSON.parse(fs.readFileSync(this.persistPath, "utf8"));
      this.usersByEmail.clear();
      this.usersById.clear();
      for (const u of raw.users || []) {
        this.usersByEmail.set(u.email, u);
        this.usersById.set(u.id, u);
      }
      this.profiles.clear();
      for (const [url, entry] of Object.entries(raw.profiles || {})) {
        this.profiles.set(url, entry);
      }
      this.userLinks.clear();
      for (const [uid, urls] of Object.entries(raw.userLinks || {})) {
        this.userLinks.set(uid, new Set(urls));
      }
    } catch {
      // ignore corrupt dev cache file
    }
  }

  _saveToDisk() {
    if (!this.persistPath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      const payload = {
        users: [...this.usersByEmail.values()],
        profiles: Object.fromEntries(this.profiles.entries()),
        userLinks: Object.fromEntries(
          [...this.userLinks.entries()].map(([uid, set]) => [uid, [...set]])
        ),
      };
      fs.writeFileSync(this.persistPath, JSON.stringify(payload, null, 2));
      this._lastMtimeMs = fs.statSync(this.persistPath).mtimeMs;
    } catch {
      // best effort in local dev
    }
  }

  async findUserByEmail(email) {
    this._loadFromDisk();
    return this.usersByEmail.get(email) || null;
  }

  async createUser({ id, email, passwordHash, role = "user" }) {
    if (this.usersByEmail.has(email)) {
      throw new HttpError(409, "An account with this email already exists.");
    }
    const user = {
      id,
      email,
      password_hash: passwordHash,
      role,
      created_at: new Date().toISOString(),
    };
    this.usersByEmail.set(email, user);
    this.usersById.set(id, user);
    this._saveToDisk();
    return user;
  }

  async getCachedProfile(normalizedUrl, ttlDays) {
    const entry = this.profiles.get(normalizedUrl);
    if (!entry || !isWithinTtl(entry.fetched_at, ttlDays)) return null;
    return entry;
  }

  async upsertProfile(normalizedUrl, slug, data) {
    const fetchedAt = new Date().toISOString();
    this.profiles.set(normalizedUrl, { data, slug, fetched_at: fetchedAt });
    this._saveToDisk();
    return fetchedAt;
  }

  async linkUserProfile(userId, normalizedUrl) {
    if (!this.userLinks.has(userId)) {
      this.userLinks.set(userId, new Set());
    }
    this.userLinks.get(userId).add(normalizedUrl);
    this._saveToDisk();
  }

  async listUserProfiles(userId) {
    const urls = this.userLinks.get(userId) || new Set();
    const out = [];
    for (const normalized_url of urls) {
      const entry = this.profiles.get(normalized_url);
      if (entry) {
        out.push({
          normalized_url,
          slug: entry.slug,
          data: entry.data,
          fetched_at: entry.fetched_at,
        });
      }
    }
    return out.sort((a, b) => b.fetched_at.localeCompare(a.fetched_at));
  }

  async countUserProfiles(userId) {
    return (await this.listUserProfiles(userId)).length;
  }

  async deleteUserProfile(userId, normalizedUrl) {
    const urls = this.userLinks.get(userId);
    if (!urls) return false;
    const deleted = urls.delete(normalizedUrl);
    if (deleted) this._saveToDisk();
    return deleted;
  }

  async clearUserProfiles(userId) {
    const urls = this.userLinks.get(userId);
    const count = urls ? urls.size : 0;
    this.userLinks.delete(userId);
    this._saveToDisk();
    return count;
  }

  async listAllProfilesAdmin() {
    return [...this.profiles.entries()].map(([normalized_url, entry]) => ({
      normalized_url,
      slug: entry.slug,
      data: entry.data,
      fetched_at: entry.fetched_at,
    }));
  }

  async clearAllProfilesAdmin() {
    const count = this.profiles.size;
    this.profiles.clear();
    this.userLinks.clear();
    this._saveToDisk();
    return count;
  }

  async consumeRateLimit(key, limit, windowSec) {
    const now = Date.now();
    const existing = this.rateLimits.get(key);
    if (!existing || now - existing.windowStartMs >= windowSec * 1000) {
      this.rateLimits.set(key, { windowStartMs: now, count: 1 });
      return { allowed: true, retryAfterSec: 0 };
    }
    if (existing.count >= limit) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((existing.windowStartMs + windowSec * 1000 - now) / 1000)
      );
      return { allowed: false, retryAfterSec };
    }
    existing.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }

  async resetRateLimit(key) {
    this.rateLimits.delete(key);
  }
}

class SupabaseRestStore {
  constructor(url, serviceKey) {
    this.backendName = "supabase_rest";
    this.client = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async findUserByEmail(email) {
    const { data, error } = await this.client
      .from("users")
      .select("id, email, password_hash, role, created_at")
      .eq("email", email)
      .maybeSingle();
    if (error) throw supabaseErr("user lookup", error);
    return data || null;
  }

  async createUser({ id, email, passwordHash, role = "user" }) {
    const { data, error } = await this.client
      .from("users")
      .insert({ id, email, password_hash: passwordHash, role })
      .select("id, email, role, created_at")
      .single();
    if (error) {
      if (error.code === "23505") {
        throw new HttpError(409, "An account with this email already exists.");
      }
      throw supabaseErr("user insert", error);
    }
    return data;
  }

  async getCachedProfile(normalizedUrl, ttlDays) {
    const { data, error } = await this.client
      .from("profile_cache")
      .select("raw_json, fetched_at")
      .eq("normalized_url", normalizedUrl)
      .maybeSingle();

    if (error) throw supabaseErr("cache read", error);
    if (!data || !isWithinTtl(data.fetched_at, ttlDays)) return null;
    return {
      data: data.raw_json,
      fetched_at: new Date(data.fetched_at).toISOString(),
    };
  }

  async upsertProfile(normalizedUrl, slug, rawJson) {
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
    if (error) throw supabaseErr("cache write", error);
    return fetchedAt;
  }

  async linkUserProfile(userId, normalizedUrl) {
    const { error } = await this.client
      .from("user_profiles")
      .upsert(
        { user_id: userId, normalized_url: normalizedUrl },
        { onConflict: "user_id,normalized_url" }
      );
    if (error) throw supabaseErr("user_profiles link", error);
  }

  async listUserProfiles(userId) {
    const { data, error } = await this.client
      .from("user_profiles")
      .select("normalized_url, profile_cache(slug, raw_json, fetched_at)")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });

    if (error) throw supabaseErr("user_profiles list", error);
    return (data || [])
      .filter((row) => row.profile_cache)
      .map((row) => ({
        normalized_url: row.normalized_url,
        slug: row.profile_cache.slug,
        data: row.profile_cache.raw_json,
        fetched_at: new Date(row.profile_cache.fetched_at).toISOString(),
      }));
  }

  async countUserProfiles(userId) {
    const { count, error } = await this.client
      .from("user_profiles")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId);
    if (error) throw supabaseErr("user_profiles count", error);
    return count || 0;
  }

  async deleteUserProfile(userId, normalizedUrl) {
    const { data, error } = await this.client
      .from("user_profiles")
      .delete()
      .eq("user_id", userId)
      .eq("normalized_url", normalizedUrl)
      .select("normalized_url");
    if (error) throw supabaseErr("user_profiles delete", error);
    return Array.isArray(data) && data.length > 0;
  }

  async clearUserProfiles(userId) {
    const { data, error } = await this.client
      .from("user_profiles")
      .delete()
      .eq("user_id", userId)
      .select("normalized_url");
    if (error) throw supabaseErr("user_profiles clear", error);
    return Array.isArray(data) ? data.length : 0;
  }

  async listAllProfilesAdmin() {
    const { data, error } = await this.client
      .from("profile_cache")
      .select("normalized_url, slug, raw_json, fetched_at")
      .order("fetched_at", { ascending: false });
    if (error) throw supabaseErr("admin list", error);
    return (data || []).map((row) => ({
      normalized_url: row.normalized_url,
      slug: row.slug,
      data: row.raw_json,
      fetched_at: new Date(row.fetched_at).toISOString(),
    }));
  }

  async clearAllProfilesAdmin() {
    const { data, error } = await this.client
      .from("profile_cache")
      .delete()
      .neq("normalized_url", "")
      .select("normalized_url");
    if (error) throw supabaseErr("admin clear", error);
    return Array.isArray(data) ? data.length : 0;
  }

  async consumeRateLimit(key, limit, windowSec) {
    // Prefer atomic Postgres RPC when available; fall back safely if RPC isn't installed yet.
    const { data: rpcRows, error: rpcErr } = await this.client.rpc("consume_rate_limit", {
      p_bucket_key: key,
      p_limit: limit,
      p_window_sec: windowSec,
    });
    const rpcRow = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
    if (!rpcErr && rpcRow && typeof rpcRow.allowed === "boolean") {
      return {
        allowed: rpcRow.allowed,
        retryAfterSec: Number(rpcRow.retry_after_sec || 0),
      };
    }

    const now = Date.now();
    const { data: existing, error } = await this.client
      .from("rate_limits")
      .select("window_start, count")
      .eq("bucket_key", key)
      .maybeSingle();

    if (error) throw supabaseErr("rate limit read", error);

    if (!existing || now - new Date(existing.window_start).getTime() >= windowSec * 1000) {
      const { error: upsertErr } = await this.client.from("rate_limits").upsert(
        { bucket_key: key, window_start: new Date(now).toISOString(), count: 1 },
        { onConflict: "bucket_key" }
      );
      if (upsertErr) throw supabaseErr("rate limit write", upsertErr);
      return { allowed: true, retryAfterSec: 0 };
    }

    if (existing.count >= limit) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((new Date(existing.window_start).getTime() + windowSec * 1000 - now) / 1000)
      );
      return { allowed: false, retryAfterSec };
    }

    const { error: incErr } = await this.client
      .from("rate_limits")
      .update({ count: existing.count + 1 })
      .eq("bucket_key", key);
    if (incErr) throw supabaseErr("rate limit update", incErr);
    return { allowed: true, retryAfterSec: 0 };
  }

  async resetRateLimit(key) {
    await this.client.from("rate_limits").delete().eq("bucket_key", key);
  }
}

class PostgresStore {
  constructor(databaseUrl) {
    this.backendName = "supabase_postgres";
    this.pool = new Pool({
      connectionString: stripSslModeParam(databaseUrl),
      max: 3,
      ssl: { rejectUnauthorized: false },
    });
    this.initialized = false;
  }

  async ensureTables() {
    if (this.initialized) return;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS profile_cache (
        normalized_url TEXT PRIMARY KEY,
        slug TEXT NOT NULL,
        raw_json JSONB NOT NULL,
        fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_profile_cache_slug ON profile_cache(slug);
      CREATE TABLE IF NOT EXISTS user_profiles (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        normalized_url TEXT NOT NULL REFERENCES profile_cache(normalized_url) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, normalized_url)
      );
      CREATE INDEX IF NOT EXISTS idx_user_profiles_user_id ON user_profiles(user_id);
      CREATE TABLE IF NOT EXISTS rate_limits (
        bucket_key TEXT PRIMARY KEY,
        window_start TIMESTAMPTZ NOT NULL,
        count INTEGER NOT NULL DEFAULT 1
      );
      ALTER TABLE users ENABLE ROW LEVEL SECURITY;
      ALTER TABLE profile_cache ENABLE ROW LEVEL SECURITY;
      ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
      ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
    `);
    this.initialized = true;
  }

  async findUserByEmail(email) {
    await this.ensureTables();
    const res = await this.pool.query(
      "SELECT id, email, password_hash, role, created_at FROM users WHERE email = $1",
      [email]
    );
    return res.rows[0] || null;
  }

  async createUser({ id, email, passwordHash, role = "user" }) {
    await this.ensureTables();
    try {
      const res = await this.pool.query(
        "INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, email, role, created_at",
        [id, email, passwordHash, role]
      );
      return res.rows[0];
    } catch (err) {
      if (err?.code === "23505") {
        throw new HttpError(409, "An account with this email already exists.");
      }
      throw err;
    }
  }

  async getCachedProfile(normalizedUrl, ttlDays) {
    await this.ensureTables();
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

  async upsertProfile(normalizedUrl, slug, rawJson) {
    await this.ensureTables();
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

  async linkUserProfile(userId, normalizedUrl) {
    await this.ensureTables();
    await this.pool.query(
      `
      INSERT INTO user_profiles (user_id, normalized_url)
      VALUES ($1, $2)
      ON CONFLICT (user_id, normalized_url) DO NOTHING
      `,
      [userId, normalizedUrl]
    );
  }

  async listUserProfiles(userId) {
    await this.ensureTables();
    const res = await this.pool.query(
      `
      SELECT up.normalized_url, pc.slug, pc.raw_json, pc.fetched_at
      FROM user_profiles up
      JOIN profile_cache pc ON pc.normalized_url = up.normalized_url
      WHERE up.user_id = $1
      ORDER BY up.created_at DESC
      `,
      [userId]
    );
    return res.rows.map((row) => ({
      normalized_url: row.normalized_url,
      slug: row.slug,
      data: row.raw_json,
      fetched_at: new Date(row.fetched_at).toISOString(),
    }));
  }

  async countUserProfiles(userId) {
    await this.ensureTables();
    const res = await this.pool.query(
      "SELECT COUNT(*)::int AS cnt FROM user_profiles WHERE user_id = $1",
      [userId]
    );
    return res.rows[0]?.cnt || 0;
  }

  async deleteUserProfile(userId, normalizedUrl) {
    await this.ensureTables();
    const res = await this.pool.query(
      "DELETE FROM user_profiles WHERE user_id = $1 AND normalized_url = $2",
      [userId, normalizedUrl]
    );
    return (res.rowCount || 0) > 0;
  }

  async clearUserProfiles(userId) {
    await this.ensureTables();
    const res = await this.pool.query("DELETE FROM user_profiles WHERE user_id = $1", [userId]);
    return res.rowCount || 0;
  }

  async listAllProfilesAdmin() {
    await this.ensureTables();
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

  async clearAllProfilesAdmin() {
    await this.ensureTables();
    const res = await this.pool.query("DELETE FROM profile_cache");
    return res.rowCount || 0;
  }

  async consumeRateLimit(key, limit, windowSec) {
    await this.ensureTables();
    const now = new Date();
    const cutoff = new Date(now.getTime() - windowSec * 1000);
    const res = await this.pool.query(
      `
      INSERT INTO rate_limits (bucket_key, window_start, count)
      VALUES ($1, $2::timestamptz, 1)
      ON CONFLICT (bucket_key) DO UPDATE SET
        count = CASE
          WHEN rate_limits.window_start < $3::timestamptz THEN 1
          ELSE rate_limits.count + 1
        END,
        window_start = CASE
          WHEN rate_limits.window_start < $3::timestamptz THEN $2::timestamptz
          ELSE rate_limits.window_start
        END
      RETURNING window_start, count
      `,
      [key, now.toISOString(), cutoff.toISOString()]
    );
    const row = res.rows[0];
    if (row.count > limit) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((new Date(row.window_start).getTime() + windowSec * 1000 - now.getTime()) / 1000)
      );
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  async resetRateLimit(key) {
    await this.ensureTables();
    await this.pool.query("DELETE FROM rate_limits WHERE bucket_key = $1", [key]);
  }
}

let devFallbackStore = null;

export function createStoreFromSettings(settings) {
  if (settings.supabaseUrl && settings.supabaseServiceRoleKey) {
    return new SupabaseRestStore(settings.supabaseUrl, settings.supabaseServiceRoleKey);
  }
  if (settings.databaseUrl) {
    return new PostgresStore(settings.databaseUrl);
  }
  if (settings.isProd) {
    throw new HttpError(
      503,
      "Database is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."
    );
  }
  if (!devFallbackStore) {
    devFallbackStore = new MemoryStore((process.env.LOCAL_DEV_STORE_FILE || "").trim());
  }
  return devFallbackStore;
}
