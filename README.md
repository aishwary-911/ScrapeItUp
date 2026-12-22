# ScrapeItUp v2 — LinkedIn Profile Extractor (Netlify + Supabase + Bright Data)

Invite-only web app that extracts LinkedIn profile details via **Bright Data Datasets API v3** and exports clean, structured **20-column CSV and Excel (`.xlsx`)** reports.

## Key v2 Features
- **Bright Data v3 Async Pipeline:** Trigger → Progress Poll → Snapshot Download (built natively for Netlify Functions with zero `apify-client` bloat).
- **Dual Input Modes:**
  - **Manual input:** Multi-row `Email` + `LinkedIn Profile URL` pairs.
  - **Bulk upload:** `.xlsx` and `.csv` upload parsed with a zero-dependency pure-Node reader (`POST /api/parse-upload`).
- **Role-Based Access (`user` vs `admin`):**
  - Standard **users** have zero access to API keys and never see provider names, dataset IDs, key tags, or usage numbers.
  - **Admins** manage multiple encrypted API keys in Supabase (AES-256-GCM) with **Name tags**, **Usage starting date** reference, **5,000/month usage bars**, automatic **1st-of-month UTC reset**, and a **Switch key** button right on the Workbench.
- **Persistent Global Key Selection:** The active key selected by Admin is enforced globally in the database across refreshes, sign-outs, deployments, and all users.
- **Limit Protection:** Hard-blocks new scrapes when `starting_usage + used_count >= monthly_limit` (default `5000`), showing a neutral warning to users and an actionable key-tag warning + `Switch key` prompt to admins.
- **20-Column Exports (`A`–`T`):** Includes `Experience Location` (`https://www.linkedin.com/search/results/people/?geoUrn=["..."]`), frozen header row, and AutoFilter.

## Quick Setup
1. **Supabase:** Run `supabase/schema.sql` in **SQL Editor → New query**.
2. **Netlify Environment Variables** (scope to **Functions**):
   - `AUTH_SIGNING_SECRET` (32+ random chars)
   - `API_KEY_ENCRYPTION_SECRET` (optional separate 32+ random chars; keep fixed once keys are saved)
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - Optional: `BRIGHTDATA_DATASET_ID` (defaults to `gd_l1viktl72bvl7bjuj0`), `ADMIN_CACHE_SECRET`
3. **Provision Users:**
   ```bash
   node scripts/create-user.mjs admin@example.com StrongPass123! --admin --sql
   node scripts/create-user.mjs member@example.com StrongPass123! --sql
   ```
4. **Tests:**
   ```bash
   npm test
   ```
