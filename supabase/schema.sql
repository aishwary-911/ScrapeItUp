-- Run this in Supabase SQL Editor (Project -> SQL Editor -> New query).
-- Safe to re-run on existing v1/v2 databases.
-- Row Level Security (RLS) is enabled on every table with NO public/anon policies,
-- ensuring the public anon key cannot read or write any data.
-- ScrapeItUp Netlify Functions access these tables using SUPABASE_SERVICE_ROLE_KEY.

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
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
CREATE INDEX IF NOT EXISTS idx_user_profiles_user_created ON user_profiles(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rate_limits (
    bucket_key TEXT PRIMARY KEY,
    window_start TIMESTAMPTZ NOT NULL,
    count INTEGER NOT NULL DEFAULT 1
);

-- ============================================================
-- v2: Admin-managed encrypted API keys & monthly usage tracking
-- ============================================================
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

-- Idempotent migration if api_keys was created earlier
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS usage_start_date DATE NOT NULL DEFAULT CURRENT_DATE;

-- Enforce at most ONE active API key globally across all users/sessions/deploys.
CREATE UNIQUE INDEX IF NOT EXISTS idx_api_keys_single_active
    ON api_keys (is_active)
    WHERE is_active = TRUE;

-- Tracks in-flight async extraction jobs so polling uses the exact key that started
-- the job (even if Admin switches keys mid-run) and prevents IDOR / double counting.
CREATE TABLE IF NOT EXISTS scrape_jobs (
    snapshot_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    api_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
    uncached_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
    usage_recorded BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scrape_jobs_user_id ON scrape_jobs(user_id);

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE profile_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE scrape_jobs ENABLE ROW LEVEL SECURITY;

-- Atomic rate-limit counter used by Netlify Functions (service role only)
CREATE OR REPLACE FUNCTION consume_rate_limit(
    p_bucket_key TEXT,
    p_limit INTEGER,
    p_window_sec INTEGER
)
RETURNS TABLE(allowed BOOLEAN, retry_after_sec INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now TIMESTAMPTZ := NOW();
    v_cutoff TIMESTAMPTZ := v_now - make_interval(secs => p_window_sec);
    v_window_start TIMESTAMPTZ;
    v_count INTEGER;
BEGIN
    INSERT INTO rate_limits (bucket_key, window_start, count)
    VALUES (p_bucket_key, v_now, 1)
    ON CONFLICT (bucket_key) DO UPDATE SET
        count = CASE
            WHEN rate_limits.window_start < v_cutoff THEN 1
            ELSE rate_limits.count + 1
        END,
        window_start = CASE
            WHEN rate_limits.window_start < v_cutoff THEN v_now
            ELSE rate_limits.window_start
        END
    RETURNING rate_limits.window_start, rate_limits.count
    INTO v_window_start, v_count;

    IF v_count > p_limit THEN
        allowed := FALSE;
        retry_after_sec := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_window_start + make_interval(secs => p_window_sec) - v_now)))::INTEGER);
    ELSE
        allowed := TRUE;
        retry_after_sec := 0;
    END IF;
    RETURN NEXT;
END;
$$;

-- Atomic API key usage increment with automatic calendar-month rollover (resets on 1st of each month)
CREATE OR REPLACE FUNCTION increment_api_key_usage(
    p_key_id TEXT,
    p_delta INTEGER,
    p_month TEXT
)
RETURNS TABLE(used_count INTEGER, monthly_limit INTEGER, usage_month TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    RETURN QUERY
    UPDATE api_keys
    SET
        used_count = CASE
            WHEN api_keys.usage_month <> p_month THEN GREATEST(0, p_delta)
            ELSE GREATEST(0, api_keys.used_count + p_delta)
        END,
        usage_month = p_month,
        updated_at = NOW()
    WHERE api_keys.id = p_key_id
    RETURNING api_keys.used_count, api_keys.monthly_limit, api_keys.usage_month;
END;
$$;

-- Single-roundtrip batch cache read (eliminates N+1 and GET URI-length limits)
CREATE OR REPLACE FUNCTION get_cached_profiles_batch(p_urls TEXT[])
RETURNS TABLE(normalized_url TEXT, slug TEXT, raw_json JSONB, fetched_at TIMESTAMPTZ)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT pc.normalized_url, pc.slug, pc.raw_json, pc.fetched_at
    FROM profile_cache pc
    WHERE pc.normalized_url = ANY(p_urls);
$$;

REVOKE ALL ON FUNCTION consume_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION consume_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION increment_api_key_usage(TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION increment_api_key_usage(TEXT, INTEGER, TEXT) TO service_role;

REVOKE ALL ON FUNCTION get_cached_profiles_batch(TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION get_cached_profiles_batch(TEXT[]) TO service_role;

-- Ensure service_role has table/schema privileges even if default grants were restricted
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;
