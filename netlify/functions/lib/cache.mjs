import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";

import { currentDateUtc, currentMonthUtc } from "./crypto.mjs";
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

function applyMonthRollover(row, month = currentMonthUtc()) {
  if (!row) return null;
  if (row.usage_month === month) {
    return { ...row, _rolledOver: false };
  }
  return {
    ...row,
    used_count: 0,
    usage_month: month,
    updated_at: new Date().toISOString(),
    _rolledOver: true,
  };
}

/**
 * Safe admin-facing representation of an API key (NEVER exposes ciphertext or plaintext secret).
 */
export function formatApiKeyPublic(row) {
  if (!row) return null;
  const usedCount = Math.max(0, Number(row.used_count) || 0);
  const monthlyLimit = Math.max(1, Number(row.monthly_limit) || 5000);
  const remaining = Math.max(0, monthlyLimit - usedCount);
  const percentUsed = Math.min(100, Math.round((usedCount / monthlyLimit) * 100));
  const rawDate = row.usage_start_date ? String(row.usage_start_date).slice(0, 10) : currentDateUtc();

  return {
    id: String(row.id),
    name: String(row.name),
    masked_key: String(row.masked_key || "••••"),
    usage_start_date: rawDate,
    used_count: usedCount,
    total_used: usedCount,
    monthly_limit: monthlyLimit,
    remaining,
    percent_used: percentUsed,
    usage_month: String(row.usage_month || currentMonthUtc()),
    is_active: Boolean(row.is_active),
    limit_reached: usedCount >= monthlyLimit,
    near_limit: usedCount >= monthlyLimit * 0.85 && usedCount < monthlyLimit,
    created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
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
    this.apiKeys = new Map(); // id -> key row
    this.scrapeJobs = new Map(); // snapshotId -> job row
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
      this.apiKeys.clear();
      for (const k of raw.apiKeys || []) {
        this.apiKeys.set(k.id, k);
      }
      this.scrapeJobs.clear();
      for (const j of raw.scrapeJobs || []) {
        this.scrapeJobs.set(j.snapshot_id, j);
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
        apiKeys: [...this.apiKeys.values()],
        scrapeJobs: [...this.scrapeJobs.values()],
      };
      fs.writeFileSync(this.persistPath, JSON.stringify(payload, null, 2));
      this._lastMtimeMs = fs.statSync(this.persistPath).mtimeMs;
    } catch {
      // best effort in local dev
    }
  }

  async findUserByEmail(email) {
    this._loadFromDisk();
    const target = String(email || "").trim().toLowerCase();
    const direct = this.usersByEmail.get(target);
    if (direct) return direct;
    for (const u of this.usersByEmail.values()) {
      if (String(u.email || "").trim().toLowerCase() === target) return u;
    }
    return null;
  }

  async createUser({ id, email, passwordHash, role = "user" }) {
    this._loadFromDisk();
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (await this.findUserByEmail(cleanEmail)) {
      throw new HttpError(409, "An account with this email already exists.");
    }
    const user = {
      id,
      email: cleanEmail,
      password_hash: passwordHash,
      role,
      created_at: new Date().toISOString(),
    };
    this.usersByEmail.set(cleanEmail, user);
    this.usersById.set(id, user);
    this._saveToDisk();
    return user;
  }

  async listUsersAdmin() {
    this._loadFromDisk();
    return [...this.usersByEmail.values()]
      .map((u) => ({ id: u.id, email: u.email, role: u.role, created_at: u.created_at }))
      .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
  }

  async upsertUserAdmin({ id, email, passwordHash, role = "user" }) {
    this._loadFromDisk();
    const cleanEmail = String(email || "").trim().toLowerCase();
    const existing = await this.findUserByEmail(cleanEmail);
    const user = existing
      ? { ...existing, email: cleanEmail, password_hash: passwordHash, role }
      : { id, email: cleanEmail, password_hash: passwordHash, role, created_at: new Date().toISOString() };
    if (existing && existing.email !== cleanEmail) {
      this.usersByEmail.delete(existing.email);
    }
    this.usersByEmail.set(cleanEmail, user);
    this.usersById.set(user.id, user);
    this._saveToDisk();
    return { id: user.id, email: user.email, role: user.role, created_at: user.created_at };
  }

  async deleteUserAdmin(id) {
    this._loadFromDisk();
    const u = this.usersById.get(id);
    if (!u) return false;
    this.usersById.delete(id);
    this.usersByEmail.delete(u.email);
    this._saveToDisk();
    return true;
  }

  async getCachedProfile(normalizedUrl, ttlDays) {
    const map = await this.getCachedProfilesBatch([normalizedUrl], ttlDays);
    return map.get(normalizedUrl) || null;
  }

  async getCachedProfilesBatch(normalizedUrls, ttlDays) {
    this._loadFromDisk();
    const out = new Map();
    for (const url of normalizedUrls || []) {
      const entry = this.profiles.get(url);
      if (entry && isWithinTtl(entry.fetched_at, ttlDays)) {
        out.set(url, entry);
      }
    }
    return out;
  }

  async upsertProfile(normalizedUrl, slug, data) {
    return this.upsertProfilesBatch([{ normalizedUrl, slug, rawJson: data }]);
  }

  async upsertProfilesBatch(items) {
    this._loadFromDisk();
    const fetchedAt = new Date().toISOString();
    for (const item of items || []) {
      this.profiles.set(item.normalizedUrl, {
        data: item.rawJson,
        slug: item.slug,
        fetched_at: fetchedAt,
      });
    }
    if ((items || []).length > 0) this._saveToDisk();
    return fetchedAt;
  }

  async linkUserProfile(userId, normalizedUrl) {
    return this.linkUserProfilesBatch(userId, [normalizedUrl]);
  }

  async linkUserProfilesBatch(userId, normalizedUrls) {
    const unique = [...new Set((normalizedUrls || []).filter(Boolean))];
    if (unique.length === 0) return;
    this._loadFromDisk();
    if (!this.userLinks.has(userId)) {
      this.userLinks.set(userId, new Set());
    }
    const set = this.userLinks.get(userId);
    for (const u of unique) set.add(u);
    this._saveToDisk();
  }

  async listUserProfiles(userId) {
    this._loadFromDisk();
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
    this._loadFromDisk();
    const urls = this.userLinks.get(userId);
    if (!urls) return false;
    const deleted = urls.delete(normalizedUrl);
    if (deleted) this._saveToDisk();
    return deleted;
  }

  async clearUserProfiles(userId) {
    this._loadFromDisk();
    const urls = this.userLinks.get(userId);
    const count = urls ? urls.size : 0;
    this.userLinks.delete(userId);
    this._saveToDisk();
    return count;
  }

  async listAllProfilesAdmin() {
    this._loadFromDisk();
    return [...this.profiles.entries()].map(([normalized_url, entry]) => ({
      normalized_url,
      slug: entry.slug,
      data: entry.data,
      fetched_at: entry.fetched_at,
    }));
  }

  async clearAllProfilesAdmin() {
    this._loadFromDisk();
    const count = this.profiles.size;
    this.profiles.clear();
    this.userLinks.clear();
    this._saveToDisk();
    return count;
  }

  // ---------- API Keys ----------
  _syncKeyRollover(row) {
    const rolled = applyMonthRollover(row);
    if (rolled?._rolledOver) {
      const { _rolledOver, ...clean } = rolled;
      this.apiKeys.set(clean.id, clean);
      this._saveToDisk();
      return clean;
    }
    if (!rolled) return null;
    const { _rolledOver, ...clean } = rolled;
    return clean;
  }

  async listApiKeys() {
    this._loadFromDisk();
    const out = [];
    for (const row of this.apiKeys.values()) {
      out.push(this._syncKeyRollover(row));
    }
    return out.sort((a, b) => {
      if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
      return String(a.created_at || "").localeCompare(String(b.created_at || ""));
    });
  }

  async getApiKeyById(id) {
    this._loadFromDisk();
    const row = this.apiKeys.get(id);
    return row ? this._syncKeyRollover(row) : null;
  }

  async getActiveApiKey() {
    this._loadFromDisk();
    for (const row of this.apiKeys.values()) {
      if (row.is_active) return this._syncKeyRollover(row);
    }
    return null;
  }

  async createApiKey({
    id,
    name,
    keyCiphertext,
    maskedKey,
    usageStartDate = currentDateUtc(),
    monthlyLimit = 5000,
    setActive = false,
  }) {
    this._loadFromDisk();
    const now = new Date().toISOString();
    const shouldActivate = setActive || this.apiKeys.size === 0;
    if (shouldActivate) {
      for (const k of this.apiKeys.values()) {
        if (k.is_active) {
          this.apiKeys.set(k.id, { ...k, is_active: false, updated_at: now });
        }
      }
    }
    const row = {
      id,
      name,
      key_ciphertext: keyCiphertext,
      masked_key: maskedKey,
      usage_start_date: usageStartDate,
      used_count: 0,
      monthly_limit: Math.max(1, Math.floor(monthlyLimit)),
      usage_month: currentMonthUtc(),
      is_active: shouldActivate,
      created_at: now,
      updated_at: now,
    };
    this.apiKeys.set(id, row);
    this._saveToDisk();
    return row;
  }

  async updateApiKey(id, patch) {
    this._loadFromDisk();
    const existing = this.apiKeys.get(id);
    if (!existing) throw new HttpError(404, "API key not found.");
    const current = this._syncKeyRollover(existing);
    const now = new Date().toISOString();
    const updated = {
      ...current,
      name: patch.name !== undefined ? patch.name : current.name,
      key_ciphertext:
        patch.keyCiphertext !== undefined ? patch.keyCiphertext : current.key_ciphertext,
      masked_key: patch.maskedKey !== undefined ? patch.maskedKey : current.masked_key,
      usage_start_date:
        patch.usageStartDate !== undefined ? patch.usageStartDate : current.usage_start_date,
      used_count:
        patch.usedCount !== undefined
          ? Math.max(0, Math.floor(patch.usedCount))
          : current.used_count,
      monthly_limit:
        patch.monthlyLimit !== undefined
          ? Math.max(1, Math.floor(patch.monthlyLimit))
          : current.monthly_limit,
      usage_month: patch.usageMonth !== undefined ? patch.usageMonth : current.usage_month,
      updated_at: now,
    };
    this.apiKeys.set(id, updated);
    this._saveToDisk();
    return updated;
  }

  async setActiveApiKey(id) {
    this._loadFromDisk();
    const target = this.apiKeys.get(id);
    if (!target) throw new HttpError(404, "API key not found.");
    const now = new Date().toISOString();
    for (const k of this.apiKeys.values()) {
      this.apiKeys.set(k.id, { ...k, is_active: k.id === id, updated_at: now });
    }
    this._saveToDisk();
    return this._syncKeyRollover(this.apiKeys.get(id));
  }

  async deleteApiKey(id) {
    this._loadFromDisk();
    const target = this.apiKeys.get(id);
    if (!target) return false;
    if (target.is_active && this.apiKeys.size > 1) {
      throw new HttpError(
        409,
        "Cannot delete the active API key while other keys exist. Switch to another key first."
      );
    }
    const deleted = this.apiKeys.delete(id);
    if (deleted) this._saveToDisk();
    return deleted;
  }

  async incrementApiKeyUsage(id, delta) {
    this._loadFromDisk();
    const existing = this.apiKeys.get(id);
    if (!existing) return null;
    const current = this._syncKeyRollover(existing);
    const updated = {
      ...current,
      used_count: Math.max(0, current.used_count + Math.max(0, Math.floor(delta))),
      updated_at: new Date().toISOString(),
    };
    this.apiKeys.set(id, updated);
    this._saveToDisk();
    return updated;
  }

  // ---------- Scrape Jobs ----------
  async createScrapeJob({ snapshotId, userId, apiKeyId, uncachedUrls }) {
    this._loadFromDisk();
    const job = {
      snapshot_id: snapshotId,
      user_id: userId,
      api_key_id: apiKeyId || null,
      uncached_urls: Array.isArray(uncachedUrls) ? uncachedUrls : [],
      usage_recorded: false,
      created_at: new Date().toISOString(),
    };
    this.scrapeJobs.set(snapshotId, job);
    this._saveToDisk();
    return job;
  }

  async getScrapeJob(snapshotId) {
    this._loadFromDisk();
    return this.scrapeJobs.get(snapshotId) || null;
  }

  async markScrapeJobUsageRecorded(snapshotId) {
    this._loadFromDisk();
    const job = this.scrapeJobs.get(snapshotId);
    if (!job || job.usage_recorded) return false;
    this.scrapeJobs.set(snapshotId, { ...job, usage_recorded: true });
    this._saveToDisk();
    return true;
  }

  // ---------- Rate Limits ----------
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
    const target = String(email || "").trim().toLowerCase();
    const { data, error } = await this.client
      .from("users")
      .select("id, email, password_hash, role, created_at")
      .eq("email", target)
      .maybeSingle();
    if (error) throw supabaseErr("user lookup", error);
    if (data) return data;

    // Fallback for accounts inserted in Supabase with mixed casing or surrounding whitespace
    const escaped = target.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
    const { data: ilikeRows, error: ilikeErr } = await this.client
      .from("users")
      .select("id, email, password_hash, role, created_at")
      .ilike("email", escaped)
      .limit(5);
    if (ilikeErr) throw supabaseErr("user lookup", ilikeErr);
    return (
      (ilikeRows || []).find((r) => String(r.email || "").trim().toLowerCase() === target) || null
    );
  }

  async createUser({ id, email, passwordHash, role = "user" }) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const { data, error } = await this.client
      .from("users")
      .insert({ id, email: cleanEmail, password_hash: passwordHash, role })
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

  async listUsersAdmin() {
    const { data, error } = await this.client
      .from("users")
      .select("id, email, role, created_at")
      .order("created_at", { ascending: true });
    if (error) throw supabaseErr("users list", error);
    return data || [];
  }

  async upsertUserAdmin({ id, email, passwordHash, role = "user" }) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const existing = await this.findUserByEmail(cleanEmail);
    if (existing) {
      const { data, error } = await this.client
        .from("users")
        .update({ email: cleanEmail, password_hash: passwordHash, role })
        .eq("id", existing.id)
        .select("id, email, role, created_at")
        .single();
      if (error) throw supabaseErr("user update", error);
      return data;
    }
    return this.createUser({ id, email: cleanEmail, passwordHash, role });
  }

  async deleteUserAdmin(id) {
    const { data, error } = await this.client
      .from("users")
      .delete()
      .eq("id", id)
      .select("id");
    if (error) throw supabaseErr("user delete", error);
    return Array.isArray(data) && data.length > 0;
  }

  async getCachedProfile(normalizedUrl, ttlDays) {
    const map = await this.getCachedProfilesBatch([normalizedUrl], ttlDays);
    return map.get(normalizedUrl) || null;
  }

  async getCachedProfilesBatch(normalizedUrls, ttlDays) {
    const unique = [...new Set((normalizedUrls || []).filter(Boolean))];
    const out = new Map();
    if (unique.length === 0) return out;

    // Prefer single-roundtrip POST RPC (avoids GET query-string URI length caps on large batches)
    const { data: rpcRows, error: rpcErr } = await this.client.rpc(
      "get_cached_profiles_batch",
      { p_urls: unique }
    );
    if (!rpcErr && Array.isArray(rpcRows)) {
      for (const row of rpcRows) {
        if (row && isWithinTtl(row.fetched_at, ttlDays)) {
          out.set(row.normalized_url, {
            data: row.raw_json,
            fetched_at: new Date(row.fetched_at).toISOString(),
          });
        }
      }
      return out;
    }

    // Fallback when RPC has not been applied yet: chunked IN queries (50 URLs per slice)
    const SLICE = 50;
    for (let i = 0; i < unique.length; i += SLICE) {
      const slice = unique.slice(i, i + SLICE);
      const { data, error } = await this.client
        .from("profile_cache")
        .select("normalized_url, raw_json, fetched_at")
        .in("normalized_url", slice);
      if (error) throw supabaseErr("cache batch read", error);
      for (const row of data || []) {
        if (isWithinTtl(row.fetched_at, ttlDays)) {
          out.set(row.normalized_url, {
            data: row.raw_json,
            fetched_at: new Date(row.fetched_at).toISOString(),
          });
        }
      }
    }
    return out;
  }

  async upsertProfile(normalizedUrl, slug, rawJson) {
    return this.upsertProfilesBatch([{ normalizedUrl, slug, rawJson }]);
  }

  async upsertProfilesBatch(items) {
    const list = items || [];
    const fetchedAt = new Date().toISOString();
    if (list.length === 0) return fetchedAt;
    const rows = list.map((item) => ({
      normalized_url: item.normalizedUrl,
      slug: item.slug,
      raw_json: item.rawJson,
      fetched_at: fetchedAt,
    }));
    const { error } = await this.client
      .from("profile_cache")
      .upsert(rows, { onConflict: "normalized_url" });
    if (error) throw supabaseErr("cache batch write", error);
    return fetchedAt;
  }

  async linkUserProfile(userId, normalizedUrl) {
    return this.linkUserProfilesBatch(userId, [normalizedUrl]);
  }

  async linkUserProfilesBatch(userId, normalizedUrls) {
    const unique = [...new Set((normalizedUrls || []).filter(Boolean))];
    if (unique.length === 0) return;
    const rows = unique.map((normalizedUrl) => ({
      user_id: userId,
      normalized_url: normalizedUrl,
    }));
    const { error } = await this.client
      .from("user_profiles")
      .upsert(rows, { onConflict: "user_id,normalized_url" });
    if (error) throw supabaseErr("user_profiles batch link", error);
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

  // ---------- API Keys ----------
  async _syncKeyRollover(row) {
    const rolled = applyMonthRollover(row);
    if (!rolled) return null;
    if (rolled._rolledOver) {
      const { error } = await this.client
        .from("api_keys")
        .update({
          used_count: 0,
          usage_month: rolled.usage_month,
          updated_at: rolled.updated_at,
        })
        .eq("id", rolled.id);
      if (error) throw supabaseErr("api_keys rollover", error);
    }
    const { _rolledOver, ...clean } = rolled;
    return clean;
  }

  async listApiKeys() {
    const { data, error } = await this.client
      .from("api_keys")
      .select("*")
      .order("is_active", { ascending: false })
      .order("created_at", { ascending: true });
    if (error) throw supabaseErr("api_keys list", error);

    const month = currentMonthUtc();
    const now = new Date().toISOString();
    const staleIds = [];
    const out = [];
    for (const row of data || []) {
      const rolled = applyMonthRollover(row, month);
      if (rolled._rolledOver) staleIds.push(rolled.id);
      const { _rolledOver, ...clean } = rolled;
      out.push(clean);
    }
    if (staleIds.length > 0) {
      const { error: rollErr } = await this.client
        .from("api_keys")
        .update({ used_count: 0, usage_month: month, updated_at: now })
        .in("id", staleIds);
      if (rollErr) throw supabaseErr("api_keys batch rollover", rollErr);
    }
    return out;
  }

  async getApiKeyById(id) {
    const { data, error } = await this.client
      .from("api_keys")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw supabaseErr("api_keys read", error);
    return data ? this._syncKeyRollover(data) : null;
  }

  async getActiveApiKey() {
    const { data, error } = await this.client
      .from("api_keys")
      .select("*")
      .eq("is_active", true)
      .maybeSingle();
    if (error) throw supabaseErr("api_keys active lookup", error);
    return data ? this._syncKeyRollover(data) : null;
  }

  async createApiKey({
    id,
    name,
    keyCiphertext,
    maskedKey,
    usageStartDate = currentDateUtc(),
    monthlyLimit = 5000,
    setActive = false,
  }) {
    const { count, error: countErr } = await this.client
      .from("api_keys")
      .select("id", { count: "exact", head: true });
    if (countErr) throw supabaseErr("api_keys count", countErr);

    const shouldActivate = setActive || (count || 0) === 0;
    const now = new Date().toISOString();

    if (shouldActivate) {
      const { error: deactErr } = await this.client
        .from("api_keys")
        .update({ is_active: false, updated_at: now })
        .eq("is_active", true);
      if (deactErr) throw supabaseErr("api_keys deactivate", deactErr);
    }

    const { data, error } = await this.client
      .from("api_keys")
      .insert({
        id,
        name,
        key_ciphertext: keyCiphertext,
        masked_key: maskedKey,
        usage_start_date: usageStartDate,
        used_count: 0,
        monthly_limit: Math.max(1, Math.floor(monthlyLimit)),
        usage_month: currentMonthUtc(),
        is_active: shouldActivate,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (error) throw supabaseErr("api_keys insert", error);
    return data;
  }

  async updateApiKey(id, patch) {
    const existing = await this.getApiKeyById(id);
    if (!existing) throw new HttpError(404, "API key not found.");
    const updates = { updated_at: new Date().toISOString() };
    if (patch.name !== undefined) updates.name = patch.name;
    if (patch.keyCiphertext !== undefined) updates.key_ciphertext = patch.keyCiphertext;
    if (patch.maskedKey !== undefined) updates.masked_key = patch.maskedKey;
    if (patch.usageStartDate !== undefined) updates.usage_start_date = patch.usageStartDate;
    if (patch.usedCount !== undefined) {
      updates.used_count = Math.max(0, Math.floor(patch.usedCount));
    }
    if (patch.monthlyLimit !== undefined) {
      updates.monthly_limit = Math.max(1, Math.floor(patch.monthlyLimit));
    }
    if (patch.usageMonth !== undefined) updates.usage_month = patch.usageMonth;

    const { data, error } = await this.client
      .from("api_keys")
      .update(updates)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw supabaseErr("api_keys update", error);
    return data;
  }

  async setActiveApiKey(id) {
    const existing = await this.getApiKeyById(id);
    if (!existing) throw new HttpError(404, "API key not found.");
    const now = new Date().toISOString();

    const { error: deactErr } = await this.client
      .from("api_keys")
      .update({ is_active: false, updated_at: now })
      .eq("is_active", true);
    if (deactErr) throw supabaseErr("api_keys deactivate", deactErr);

    const { data, error } = await this.client
      .from("api_keys")
      .update({ is_active: true, updated_at: now })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw supabaseErr("api_keys activate", error);
    return this._syncKeyRollover(data);
  }

  async deleteApiKey(id) {
    const target = await this.getApiKeyById(id);
    if (!target) return false;
    if (target.is_active) {
      const { count } = await this.client
        .from("api_keys")
        .select("id", { count: "exact", head: true });
      if ((count || 0) > 1) {
        throw new HttpError(
          409,
          "Cannot delete the active API key while other keys exist. Switch to another key first."
        );
      }
    }
    const { data, error } = await this.client
      .from("api_keys")
      .delete()
      .eq("id", id)
      .select("id");
    if (error) throw supabaseErr("api_keys delete", error);
    return Array.isArray(data) && data.length > 0;
  }

  async incrementApiKeyUsage(id, delta) {
    const month = currentMonthUtc();
    const safeDelta = Math.max(0, Math.floor(delta));
    const { data: rpcRows, error: rpcErr } = await this.client.rpc("increment_api_key_usage", {
      p_key_id: id,
      p_delta: safeDelta,
      p_month: month,
    });
    const rpcRow = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
    if (!rpcErr && rpcRow) {
      return this.getApiKeyById(id);
    }

    // Fallback when RPC isn't installed yet
    const existing = await this.getApiKeyById(id);
    if (!existing) return null;
    return this.updateApiKey(id, {
      usedCount: existing.used_count + safeDelta,
      usageMonth: month,
    });
  }

  // ---------- Scrape Jobs ----------
  async createScrapeJob({ snapshotId, userId, apiKeyId, uncachedUrls }) {
    const { data, error } = await this.client
      .from("scrape_jobs")
      .insert({
        snapshot_id: snapshotId,
        user_id: userId,
        api_key_id: apiKeyId || null,
        uncached_urls: Array.isArray(uncachedUrls) ? uncachedUrls : [],
        usage_recorded: false,
      })
      .select("*")
      .single();
    if (error) throw supabaseErr("scrape_jobs insert", error);
    return data;
  }

  async getScrapeJob(snapshotId) {
    const { data, error } = await this.client
      .from("scrape_jobs")
      .select("*")
      .eq("snapshot_id", snapshotId)
      .maybeSingle();
    if (error) throw supabaseErr("scrape_jobs read", error);
    return data || null;
  }

  async markScrapeJobUsageRecorded(snapshotId) {
    const { data, error } = await this.client
      .from("scrape_jobs")
      .update({ usage_recorded: true })
      .eq("snapshot_id", snapshotId)
      .eq("usage_recorded", false)
      .select("snapshot_id");
    if (error) throw supabaseErr("scrape_jobs mark recorded", error);
    return Array.isArray(data) && data.length > 0;
  }

  // ---------- Rate Limits ----------
  async consumeRateLimit(key, limit, windowSec) {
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
      CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key_ciphertext TEXT NOT NULL,
        masked_key TEXT NOT NULL,
        usage_start_date DATE NOT NULL DEFAULT CURRENT_DATE,
        used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
        monthly_limit INTEGER NOT NULL DEFAULT 5000 CHECK (monthly_limit >= 1),
        usage_month TEXT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS usage_start_date DATE NOT NULL DEFAULT CURRENT_DATE;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_api_keys_single_active
        ON api_keys (is_active) WHERE is_active = TRUE;
      CREATE TABLE IF NOT EXISTS scrape_jobs (
        snapshot_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        api_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
        uncached_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
        usage_recorded BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE users ENABLE ROW LEVEL SECURITY;
      ALTER TABLE profile_cache ENABLE ROW LEVEL SECURITY;
      ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
      ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
      ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
      ALTER TABLE scrape_jobs ENABLE ROW LEVEL SECURITY;
    `);
    this.initialized = true;
  }

  async findUserByEmail(email) {
    await this.ensureTables();
    const target = String(email || "").trim().toLowerCase();
    const res = await this.pool.query(
      "SELECT id, email, password_hash, role, created_at FROM users WHERE LOWER(TRIM(email)) = $1 LIMIT 1",
      [target]
    );
    return res.rows[0] || null;
  }

  async createUser({ id, email, passwordHash, role = "user" }) {
    await this.ensureTables();
    const cleanEmail = String(email || "").trim().toLowerCase();
    try {
      const res = await this.pool.query(
        "INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, email, role, created_at",
        [id, cleanEmail, passwordHash, role]
      );
      return res.rows[0];
    } catch (err) {
      if (err?.code === "23505") {
        throw new HttpError(409, "An account with this email already exists.");
      }
      throw err;
    }
  }

  async listUsersAdmin() {
    await this.ensureTables();
    const res = await this.pool.query(
      "SELECT id, email, role, created_at FROM users ORDER BY created_at ASC"
    );
    return res.rows;
  }

  async upsertUserAdmin({ id, email, passwordHash, role = "user" }) {
    await this.ensureTables();
    const cleanEmail = String(email || "").trim().toLowerCase();
    const existing = await this.findUserByEmail(cleanEmail);
    if (existing) {
      const res = await this.pool.query(
        "UPDATE users SET email = $1, password_hash = $2, role = $3 WHERE id = $4 RETURNING id, email, role, created_at",
        [cleanEmail, passwordHash, role, existing.id]
      );
      return res.rows[0];
    }
    return this.createUser({ id, email: cleanEmail, passwordHash, role });
  }

  async deleteUserAdmin(id) {
    await this.ensureTables();
    const res = await this.pool.query("DELETE FROM users WHERE id = $1", [id]);
    return (res.rowCount || 0) > 0;
  }

  async getCachedProfile(normalizedUrl, ttlDays) {
    const map = await this.getCachedProfilesBatch([normalizedUrl], ttlDays);
    return map.get(normalizedUrl) || null;
  }

  async getCachedProfilesBatch(normalizedUrls, ttlDays) {
    await this.ensureTables();
    const unique = [...new Set((normalizedUrls || []).filter(Boolean))];
    const out = new Map();
    if (unique.length === 0) return out;
    const res = await this.pool.query(
      "SELECT normalized_url, raw_json, fetched_at FROM profile_cache WHERE normalized_url = ANY($1::text[])",
      [unique]
    );
    for (const row of res.rows) {
      if (isWithinTtl(row.fetched_at, ttlDays)) {
        out.set(row.normalized_url, {
          data: row.raw_json,
          fetched_at: new Date(row.fetched_at).toISOString(),
        });
      }
    }
    return out;
  }

  async upsertProfile(normalizedUrl, slug, rawJson) {
    return this.upsertProfilesBatch([{ normalizedUrl, slug, rawJson }]);
  }

  async upsertProfilesBatch(items) {
    await this.ensureTables();
    const list = items || [];
    const fetchedAt = new Date().toISOString();
    if (list.length === 0) return fetchedAt;
    const urls = list.map((i) => i.normalizedUrl);
    const slugs = list.map((i) => i.slug);
    const payloads = list.map((i) => JSON.stringify(i.rawJson));
    await this.pool.query(
      `
      INSERT INTO profile_cache (normalized_url, slug, raw_json, fetched_at)
      SELECT u, s, r, $4::timestamptz
      FROM UNNEST($1::text[], $2::text[], $3::jsonb[]) AS t(u, s, r)
      ON CONFLICT (normalized_url) DO UPDATE SET
        slug = EXCLUDED.slug,
        raw_json = EXCLUDED.raw_json,
        fetched_at = EXCLUDED.fetched_at
      `,
      [urls, slugs, payloads, fetchedAt]
    );
    return fetchedAt;
  }

  async linkUserProfile(userId, normalizedUrl) {
    return this.linkUserProfilesBatch(userId, [normalizedUrl]);
  }

  async linkUserProfilesBatch(userId, normalizedUrls) {
    await this.ensureTables();
    const unique = [...new Set((normalizedUrls || []).filter(Boolean))];
    if (unique.length === 0) return;
    await this.pool.query(
      `
      INSERT INTO user_profiles (user_id, normalized_url)
      SELECT $1, u FROM UNNEST($2::text[]) AS t(u)
      ON CONFLICT (user_id, normalized_url) DO NOTHING
      `,
      [userId, unique]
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

  // ---------- API Keys ----------
  async _syncKeyRollover(row) {
    const rolled = applyMonthRollover(row);
    if (!rolled) return null;
    if (rolled._rolledOver) {
      await this.pool.query(
        "UPDATE api_keys SET used_count = 0, usage_month = $1, updated_at = NOW() WHERE id = $2",
        [rolled.usage_month, rolled.id]
      );
    }
    const { _rolledOver, ...clean } = rolled;
    return clean;
  }

  async listApiKeys() {
    await this.ensureTables();
    const res = await this.pool.query(
      "SELECT * FROM api_keys ORDER BY is_active DESC, created_at ASC"
    );
    const month = currentMonthUtc();
    const staleIds = [];
    const out = [];
    for (const row of res.rows) {
      const rolled = applyMonthRollover(row, month);
      if (rolled._rolledOver) staleIds.push(rolled.id);
      const { _rolledOver, ...clean } = rolled;
      out.push(clean);
    }
    if (staleIds.length > 0) {
      await this.pool.query(
        "UPDATE api_keys SET used_count = 0, usage_month = $1, updated_at = NOW() WHERE id = ANY($2::text[])",
        [month, staleIds]
      );
    }
    return out;
  }

  async getApiKeyById(id) {
    await this.ensureTables();
    const res = await this.pool.query("SELECT * FROM api_keys WHERE id = $1", [id]);
    return res.rows[0] ? this._syncKeyRollover(res.rows[0]) : null;
  }

  async getActiveApiKey() {
    await this.ensureTables();
    const res = await this.pool.query("SELECT * FROM api_keys WHERE is_active = TRUE LIMIT 1");
    return res.rows[0] ? this._syncKeyRollover(res.rows[0]) : null;
  }

  async createApiKey({
    id,
    name,
    keyCiphertext,
    maskedKey,
    usageStartDate = currentDateUtc(),
    monthlyLimit = 5000,
    setActive = false,
  }) {
    await this.ensureTables();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const cntRes = await client.query("SELECT COUNT(*)::int AS cnt FROM api_keys");
      const shouldActivate = setActive || (cntRes.rows[0]?.cnt || 0) === 0;
      if (shouldActivate) {
        await client.query("UPDATE api_keys SET is_active = FALSE, updated_at = NOW() WHERE is_active = TRUE");
      }
      const res = await client.query(
        `
        INSERT INTO api_keys (id, name, key_ciphertext, masked_key, usage_start_date, used_count, monthly_limit, usage_month, is_active)
        VALUES ($1, $2, $3, $4, $5::date, 0, $6, $7, $8)
        RETURNING *
        `,
        [
          id,
          name,
          keyCiphertext,
          maskedKey,
          usageStartDate,
          Math.max(1, Math.floor(monthlyLimit)),
          currentMonthUtc(),
          shouldActivate,
        ]
      );
      await client.query("COMMIT");
      return res.rows[0];
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async updateApiKey(id, patch) {
    await this.ensureTables();
    const current = await this.getApiKeyById(id);
    if (!current) throw new HttpError(404, "API key not found.");
    const res = await this.pool.query(
      `
      UPDATE api_keys
      SET name = $1,
          key_ciphertext = $2,
          masked_key = $3,
          usage_start_date = $4::date,
          used_count = $5,
          monthly_limit = $6,
          usage_month = $7,
          updated_at = NOW()
      WHERE id = $8
      RETURNING *
      `,
      [
        patch.name !== undefined ? patch.name : current.name,
        patch.keyCiphertext !== undefined ? patch.keyCiphertext : current.key_ciphertext,
        patch.maskedKey !== undefined ? patch.maskedKey : current.masked_key,
        patch.usageStartDate !== undefined ? patch.usageStartDate : current.usage_start_date,
        patch.usedCount !== undefined ? Math.max(0, Math.floor(patch.usedCount)) : current.used_count,
        patch.monthlyLimit !== undefined ? Math.max(1, Math.floor(patch.monthlyLimit)) : current.monthly_limit,
        patch.usageMonth !== undefined ? patch.usageMonth : current.usage_month,
        id,
      ]
    );
    return res.rows[0];
  }

  async setActiveApiKey(id) {
    await this.ensureTables();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const check = await client.query("SELECT id FROM api_keys WHERE id = $1", [id]);
      if (check.rowCount === 0) throw new HttpError(404, "API key not found.");
      await client.query("UPDATE api_keys SET is_active = FALSE, updated_at = NOW() WHERE is_active = TRUE");
      const res = await client.query(
        "UPDATE api_keys SET is_active = TRUE, updated_at = NOW() WHERE id = $1 RETURNING *",
        [id]
      );
      await client.query("COMMIT");
      return this._syncKeyRollover(res.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async deleteApiKey(id) {
    await this.ensureTables();
    const target = await this.getApiKeyById(id);
    if (!target) return false;
    if (target.is_active) {
      const cnt = await this.pool.query("SELECT COUNT(*)::int AS cnt FROM api_keys");
      if ((cnt.rows[0]?.cnt || 0) > 1) {
        throw new HttpError(
          409,
          "Cannot delete the active API key while other keys exist. Switch to another key first."
        );
      }
    }
    const res = await this.pool.query("DELETE FROM api_keys WHERE id = $1", [id]);
    return (res.rowCount || 0) > 0;
  }

  async incrementApiKeyUsage(id, delta) {
    await this.ensureTables();
    const month = currentMonthUtc();
    const safeDelta = Math.max(0, Math.floor(delta));
    const res = await this.pool.query(
      `
      UPDATE api_keys
      SET
        used_count = CASE
          WHEN usage_month <> $2 THEN $3
          ELSE used_count + $3
        END,
        usage_month = $2,
        updated_at = NOW()
      WHERE id = $1
      RETURNING *
      `,
      [id, month, safeDelta]
    );
    return res.rows[0] || null;
  }

  // ---------- Scrape Jobs ----------
  async createScrapeJob({ snapshotId, userId, apiKeyId, uncachedUrls }) {
    await this.ensureTables();
    const res = await this.pool.query(
      `
      INSERT INTO scrape_jobs (snapshot_id, user_id, api_key_id, uncached_urls, usage_recorded)
      VALUES ($1, $2, $3, $4::jsonb, FALSE)
      RETURNING *
      `,
      [snapshotId, userId, apiKeyId || null, JSON.stringify(uncachedUrls || [])]
    );
    return res.rows[0];
  }

  async getScrapeJob(snapshotId) {
    await this.ensureTables();
    const res = await this.pool.query("SELECT * FROM scrape_jobs WHERE snapshot_id = $1", [snapshotId]);
    return res.rows[0] || null;
  }

  async markScrapeJobUsageRecorded(snapshotId) {
    await this.ensureTables();
    const res = await this.pool.query(
      "UPDATE scrape_jobs SET usage_recorded = TRUE WHERE snapshot_id = $1 AND usage_recorded = FALSE",
      [snapshotId]
    );
    return (res.rowCount || 0) > 0;
  }

  // ---------- Rate Limits ----------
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
