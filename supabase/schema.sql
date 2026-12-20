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
