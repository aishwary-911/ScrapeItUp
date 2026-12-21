# ScrapeItUp — Invite-Only LinkedIn Profile to CSV (Netlify + Supabase)

**100% Netlify + Supabase** web application that analyzes public LinkedIn profile URLs via Apify (`supreme_coder/linkedin-profile-scraper`) using **Bring Your Own Key (BYOK)**, restricts access to **pre-approved accounts only** (public signup disabled), isolates saved profiles per user in **Supabase** (with Row Level Security enabled), and exports all available fields to **CSV**.

## Adding Approved Users

### For Supabase (Production)
Generate a ready-to-run `INSERT` statement with a `scrypt`-hashed password:
```powershell
node scripts/create-user.mjs alice@example.com "StrongPass123!" --sql
```
Paste the printed `INSERT INTO users ...` statement into **Supabase → SQL Editor → Run**.

*(Or if `.env` contains `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`, omit `--sql` to insert directly.)*

## Run Tests
```powershell
npm.cmd test
```
