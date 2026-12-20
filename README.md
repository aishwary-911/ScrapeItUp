# ScrapeItUp — BYOK LinkedIn Profile to CSV (Netlify + Supabase)

**100% Netlify + Supabase** web application that analyzes public LinkedIn profile URLs via Apify (`supreme_coder/linkedin-profile-scraper`) using **Bring Your Own Key (BYOK)**, isolates user history with **scrypt + HttpOnly cookie authentication**, caches scraped profiles in **Supabase** (with Row Level Security enabled), and exports all available fields to **CSV**.

## Security & Architecture Highlights
- **Authentication & Password Hashing:** `POST /api/auth?action=register|login|logout` hashes passwords with `crypto.scrypt` (random 16-byte salt) and issues `HttpOnly`, `SameSite=Lax`, `HS256`-signed session cookies (`__Host-scrapeitup_session` on HTTPS).
- **Per-User Cache Isolation (IDOR Protection) & RLS:** `supabase/schema.sql` enables Row Level Security (`RLS`) with zero public `anon` policies across `users`, `profile_cache`, `user_profiles`, and `rate_limits`. Each user only accesses their own `user_profiles` history.
- **Admin Route Protection:** Global cache operations (`?scope=all`) require an admin role or matching `X-Admin-Secret` header (`ADMIN_CACHE_SECRET`) verified with `crypto.timingSafeEqual`.
- **Rate Limiting, CSRF & Security Headers:** IP-based rate limits (`rate_limits`), `Origin`/`Referer` verification on `POST`/`DELETE`, URL/array bounds, XSS-safe link sanitization, formula-injection CSV escaping, HSTS, and strict Content-Security-Policy in `netlify.toml`.

## Setup
1. Run `supabase/schema.sql` in your Supabase **SQL Editor**.
2. Set `AUTH_SIGNING_SECRET` (32+ random chars), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and optional `ADMIN_CACHE_SECRET` in Netlify **Environment variables**.
3. Deploy to Netlify (`publish = "static"`, `functions = "netlify/functions"`).

## Run Tests
```powershell
npm.cmd test
```
