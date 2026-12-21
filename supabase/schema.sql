-- Run this in Supabase SQL Editor (Project -> SQL Editor -> New query).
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

CREATE TABLE IF NOT EXISTS rate_limits (
    bucket_key TEXT PRIMARY KEY,
    window_start TIMESTAMPTZ NOT NULL,
    count INTEGER NOT NULL DEFAULT 1
);

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE profile_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;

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

REVOKE ALL ON FUNCTION consume_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION consume_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;
