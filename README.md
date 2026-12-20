# LinkedIn Profile Analyzer (BYOK) -> CSV

**100% Netlify + Supabase** web application that analyzes LinkedIn profile URLs via Apify (`supreme_coder/linkedin-profile-scraper`) using **Bring Your Own Key (BYOK)**, caches scraped profiles in **Supabase** ($0 repeat lookups), and exports all available fields to **CSV**.

## Architecture
- **Frontend (`static/`):** Static HTML/CSS/JS hosted directly on Netlify.
- **Backend (`netlify/functions/`):** Node.js Netlify Functions using an **async Start + Poll** flow (`analyze-start` -> `analyze-status`) so every function finishes in ~1–2 seconds (safely inside Netlify Free tier's 10-second timeout).
- **Database (`Supabase`):** Stores `profile_cache` via `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (or `DATABASE_URL`).

## Run Tests
```powershell
npm.cmd test
```
