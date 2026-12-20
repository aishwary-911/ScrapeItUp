# LinkedIn Profile Analyzer (BYOK) -> CSV

A Python FastAPI web application integrated with the Apify `supreme_coder/linkedin-profile-scraper` Actor (`apify-client`) supporting **Bring Your Own Key (BYOK)**, **Supabase PostgreSQL / local SQLite caching** ($0 repeat lookups), and **full CSV export**.

## Features
- **BYOK (Bring Your Own Key):** Users paste their own free `$5/month` Apify API token in the browser UI (with optional browser-only `localStorage` persistence and a **Verify** button). Server `.env` token is optional.
- **Dual Database Cache:** Uses **Supabase PostgreSQL** when `DATABASE_URL` is configured, or **local SQLite** (`data/profiles_cache.db`) when omitted.
- **Credit Guardrails:** Caps uncached URLs per run (`MAX_URLS_PER_RUN`) and passes `max_total_charge_usd` to `Actor.call()`.
- **Full CSV Export:** Flattens profile fields, positions, education, skills, certifications, languages, honors, and any extra fields returned by Apify into UTF-8 BOM CSV ready for Excel or Google Sheets.

---

## Local Setup

1. **Create & activate a virtual environment** (already created in `.venv` if running locally):
   ```powershell
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   ```
2. **Environment file (optional for pure BYOK + SQLite):**
   ```powershell
   Copy-Item .env.example .env
   ```
3. **Run the app:**
   ```powershell
   .\.venv\Scripts\python.exe -m uvicorn backend.main:app --reload --port 8000
   ```
4. Open `http://127.0.0.1:8000`, paste your free Apify API token (`https://console.apify.com/settings/integrations`), click **Verify**, and analyze LinkedIn profile URLs.

---

## Git + Supabase + Render + Netlify Deployment

### 1. Push to GitHub
```powershell
git init
git branch -M main
git add .
git commit -m "Initial commit: BYOK LinkedIn Profile Analyzer"
git remote add origin https://github.com/<your-username>/<your-repo>.git
git push -u origin main
```

### 2. Create Supabase Database
1. Create a free project at [supabase.com](https://supabase.com/).
2. Run this in Supabase **SQL Editor** (or let the backend auto-create it on first request):
   ```sql
   CREATE TABLE IF NOT EXISTS profile_cache (
       normalized_url TEXT PRIMARY KEY,
       slug TEXT NOT NULL,
       raw_json JSONB NOT NULL,
       fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   );
   CREATE INDEX IF NOT EXISTS idx_profile_cache_slug ON profile_cache(slug);
   ```
3. Copy your **Session Pooler** URI (port `5432`) from **Connect** -> **URI** and append `?sslmode=require`.

### 3. Host Backend on Render (`render.yaml`)
1. On [render.com](https://render.com/), create a **Web Service** (or Blueprint from `render.yaml`) from your GitHub repo.
2. Set `DATABASE_URL` to your Supabase Session Pooler URI. Leave `APIFY_API_TOKEN` empty for strict BYOK mode.
3. Copy your deployed Render URL (e.g. `https://linkedin-profile-analyzer-api.onrender.com`).

### 4. Host Frontend on Netlify (`netlify.toml`)
1. Update `netlify.toml` with your Render backend URL and push to GitHub.
2. On [app.netlify.com](https://app.netlify.com/), **Import an existing project** from GitHub. Netlify publishes `static/` and proxies `/api/*` to your FastAPI backend.
