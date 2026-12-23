# ScrapeItUp v2 — LinkedIn Profile Extractor (Netlify + Supabase)

Invite-only web app that extracts full LinkedIn profile details (`Designation`, `Experience`, `Employment Type`, `Employees`, `Industry`, `Headline`, and `Experience Location` `geoUrn`) via Apify (`supreme_coder/linkedin-profile-scraper`) and exports structured **20-column CSV and Excel (`.xlsx`)** reports.

## Key v2 Features
- **Async REST Pipeline:** Trigger → Poll → Dataset Items (zero heavy `apify-client` dependencies, 0 npm vulnerabilities).
- **Dual Input Modes:**
  - **Classic paragraph input:** Paste emails and LinkedIn profile URLs in any format — auto-pairs them in a live preview table.
  - **Bulk upload:** `.xlsx` and `.csv` upload parsed with a zero-dependency pure-Node reader (`POST /api/parse-upload`), with automatic batch chunking.
- **Role-Based Access (`user` vs `admin`):**
  - Standard **users** have zero access to API keys and never see provider names, key tags, or usage numbers.
  - **Admins** manage multiple encrypted API keys in Supabase (`api_keys`, AES-256-GCM) with **Name tags**, **Usage starting date** reference, **5,000/month usage bars**, automatic **1st-of-month UTC reset**, a **Switch key** button right on the Workbench, and an inline **User Accounts** panel (`/api/admin-users`) to create users or reset passwords safely with `scrypt`.
- **Dark Theme Switch:** Logged-in header button to toggle Light / Dark mode cleanly.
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
