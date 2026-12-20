const STORAGE_KEY = "linkedin_analyzer_apify_token";
const POLL_INTERVAL_MS = 2500;
const MAX_POLL_WAIT_MS = 180000;

const state = {
  lastResult: null,
  health: null,
};

const el = {
  tokenStatusPill: document.getElementById("token-status-pill"),
  dbStatusPill: document.getElementById("db-status-pill"),
  cacheCountPill: document.getElementById("cache-count-pill"),
  limitPill: document.getElementById("limit-pill"),
  tokenOptionalHint: document.getElementById("token-optional-hint"),
  apifyToken: document.getElementById("apify-token"),
  toggleTokenBtn: document.getElementById("toggle-token-btn"),
  verifyTokenBtn: document.getElementById("verify-token-btn"),
  forgetTokenBtn: document.getElementById("forget-token-btn"),
  rememberToken: document.getElementById("remember-token"),
  tokenVerifyStatus: document.getElementById("token-verify-status"),
  urlsInput: document.getElementById("urls-input"),
  urlCountHint: document.getElementById("url-count-hint"),
  urlFileInput: document.getElementById("url-file-input"),
  sampleBtn: document.getElementById("sample-btn"),
  scrapeCompany: document.getElementById("scrape-company"),
  findContacts: document.getElementById("find-contacts"),
  bypassCache: document.getElementById("bypass-cache"),
  compassGroup: document.getElementById("compass-group"),
  compassToken: document.getElementById("compass-token"),
  analyzeForm: document.getElementById("analyze-form"),
  analyzeBtn: document.getElementById("analyze-btn"),
  analyzeSpinner: document.getElementById("analyze-spinner"),
  analyzeBtnText: document.getElementById("analyze-btn-text"),
  errorBanner: document.getElementById("error-banner"),
  resultsSection: document.getElementById("results-section"),
  runSummary: document.getElementById("run-summary"),
  datasetLink: document.getElementById("dataset-link"),
  resultsTbody: document.getElementById("results-tbody"),
  downloadCsvBtn: document.getElementById("download-csv-btn"),
  downloadJsonBtn: document.getElementById("download-json-btn"),
  loadCacheBtn: document.getElementById("load-cache-btn"),
  cacheSection: document.getElementById("cache-section"),
  cacheTbody: document.getElementById("cache-tbody"),
  clearCacheBtn: document.getElementById("clear-cache-btn"),
  closeCacheBtn: document.getElementById("close-cache-btn"),
  detailModal: document.getElementById("detail-modal"),
  modalTitle: document.getElementById("modal-title"),
  modalBody: document.getElementById("modal-body"),
  closeModalBtn: document.getElementById("close-modal-btn"),
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadSavedToken() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    el.apifyToken.value = saved;
    el.rememberToken.checked = true;
    el.forgetTokenBtn.classList.remove("hidden");
  }
}

function syncSavedToken() {
  const token = el.apifyToken.value.trim();
  if (el.rememberToken.checked && token) {
    localStorage.setItem(STORAGE_KEY, token);
    el.forgetTokenBtn.classList.remove("hidden");
  } else if (!el.rememberToken.checked) {
    localStorage.removeItem(STORAGE_KEY);
    el.forgetTokenBtn.classList.add("hidden");
  }
}

function parseUrls(rawText) {
  return rawText
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function updateUrlCountHint() {
  const urls = parseUrls(el.urlsInput.value);
  const validCount = urls.filter((u) => /linkedin\.com\/in\/[^/?#]+/i.test(u)).length;
  el.urlCountHint.textContent = `${validCount} profile URL${validCount === 1 ? "" : "s"} detected`;
}

function showError(message) {
  el.errorBanner.textContent = message;
  el.errorBanner.classList.remove("hidden");
}

function clearError() {
  el.errorBanner.textContent = "";
  el.errorBanner.classList.add("hidden");
}

function setLoading(loading, label = "Scraping & Caching...") {
  el.analyzeBtn.disabled = loading;
  el.analyzeSpinner.classList.toggle("hidden", !loading);
  el.analyzeBtnText.textContent = loading ? label : "Analyze Profiles";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function fetchHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    state.health = data;

    el.cacheCountPill.textContent = `Cached: ${data.cached_profiles_count}`;
    el.limitPill.textContent = `Limit: ${data.max_urls_per_run} / run · TTL ${data.cache_ttl_days}d`;

    if (data.database_backend === "supabase_rest" || data.database_backend === "supabase_postgres") {
      el.dbStatusPill.textContent = "DB: Supabase";
      el.dbStatusPill.className = "pill pill-accent";
    } else {
      el.dbStatusPill.textContent = "DB: Not Configured";
      el.dbStatusPill.className = "pill pill-warn";
    }

    if (data.server_token_configured) {
      el.tokenStatusPill.textContent = "BYOK + Server Fallback";
      el.tokenStatusPill.className = "pill pill-ok";
      el.tokenOptionalHint.textContent = "(optional — overrides server fallback token)";
    } else {
      el.tokenStatusPill.textContent = "BYOK Mode";
      el.tokenStatusPill.className = "pill pill-warn";
      el.tokenOptionalHint.textContent = "(required for uncached profiles)";
    }
  } catch {
    el.tokenStatusPill.textContent = "API unreachable";
    el.tokenStatusPill.className = "pill pill-warn";
  }
}

async function handleVerifyToken() {
  const token = el.apifyToken.value.trim();
  if (!token) {
    el.tokenVerifyStatus.textContent = "Paste an Apify token first.";
    el.tokenVerifyStatus.className = "status-err-text";
    return;
  }

  el.verifyTokenBtn.disabled = true;
  el.tokenVerifyStatus.textContent = "Verifying...";
  el.tokenVerifyStatus.className = "muted";

  try {
    const res = await fetch("/api/verify-token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apify_token: token }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || "Invalid Apify token.");
    }
    const planLabel = data.plan_id ? ` (${data.plan_id})` : "";
    el.tokenVerifyStatus.textContent = `✓ Verified: @${data.username || "user"}${planLabel}`;
    el.tokenVerifyStatus.className = "status-ok-text";
    syncSavedToken();
  } catch (err) {
    el.tokenVerifyStatus.textContent = err.message;
    el.tokenVerifyStatus.className = "status-err-text";
  } finally {
    el.verifyTokenBtn.disabled = false;
  }
}

function openDetailModal(title, flatProfile) {
  el.modalTitle.textContent = title || "Profile Details";
  const entries = Object.entries(flatProfile).filter(([, v]) => v !== "");
  el.modalBody.innerHTML = `
    <div class="detail-kv">
      ${entries
        .map(
          ([k, v]) => `
            <div class="detail-key">${escapeHtml(k)}</div>
            <div class="detail-val">${escapeHtml(v)}</div>
          `
        )
        .join("")}
    </div>
  `;
  el.detailModal.classList.remove("hidden");
}

function renderResults(result) {
  state.lastResult = result;
  el.resultsSection.classList.remove("hidden");

  const summaryParts = [
    `${result.profiles.length} profile(s) ready`,
    `${result.cached_count} served from cache ($0)`,
    `${result.scraped_count} fetched via Apify`,
  ];
  if (result.missing_urls && result.missing_urls.length > 0) {
    summaryParts.push(`${result.missing_urls.length} returned no data`);
  }
  el.runSummary.textContent = summaryParts.join(" · ");

  if (result.dataset_url) {
    el.datasetLink.href = result.dataset_url;
    el.datasetLink.classList.remove("hidden");
  } else {
    el.datasetLink.classList.add("hidden");
  }

  el.resultsTbody.innerHTML = "";
  result.profiles.forEach((profile, idx) => {
    const flat = result.flattened_profiles[idx] || {};
    const tr = document.createElement("tr");
    const roleCompany = [flat.job_title, flat.company_name].filter(Boolean).join(" @ ");
    const sourceBadge =
      profile.source === "cache"
        ? '<span class="badge badge-cache">Cache ($0)</span>'
        : '<span class="badge badge-apify">Apify</span>';

    tr.innerHTML = `
      <td>
        <strong>${escapeHtml(flat.full_name || profile.slug || "Unknown")}</strong><br />
        <a href="${escapeHtml(flat.profile_url || profile.normalized_url)}" target="_blank" rel="noopener noreferrer" class="text-link">Profile ↗</a>
      </td>
      <td>${escapeHtml(flat.headline || "—")}</td>
      <td>${escapeHtml(roleCompany || "—")}</td>
      <td>${escapeHtml(flat.location || flat.country || "—")}</td>
      <td>${escapeHtml(flat.followers || "—")}</td>
      <td>${sourceBadge}</td>
      <td><button type="button" class="btn btn-ghost btn-sm inspect-btn">View All</button></td>
    `;
    tr.querySelector(".inspect-btn").addEventListener("click", () => {
      openDetailModal(flat.full_name || profile.normalized_url, flat);
    });
    el.resultsTbody.appendChild(tr);
  });

  if (typeof result.cached_profiles_count === "number") {
    el.cacheCountPill.textContent = `Cached: ${result.cached_profiles_count}`;
  }
}

function mergeOrderedResults(startData, pollData) {
  const byUrl = new Map();
  const flatByUrl = new Map();

  (startData.cached_profiles || []).forEach((p, i) => {
    byUrl.set(p.normalized_url, p);
    flatByUrl.set(p.normalized_url, (startData.flattened_cached_profiles || [])[i] || {});
  });

  (pollData.scraped_profiles || []).forEach((p, i) => {
    byUrl.set(p.normalized_url, p);
    flatByUrl.set(p.normalized_url, (pollData.flattened_scraped_profiles || [])[i] || {});
  });

  const profiles = [];
  const flattened_profiles = [];
  for (const normUrl of startData.ordered_urls || []) {
    if (byUrl.has(normUrl)) {
      profiles.push(byUrl.get(normUrl));
      flattened_profiles.push(flatByUrl.get(normUrl));
    }
  }

  return {
    profiles,
    flattened_profiles,
    cached_count: (startData.cached_profiles || []).length,
    scraped_count: (pollData.scraped_profiles || []).length,
    missing_urls: pollData.missing_urls || [],
    dataset_url: pollData.dataset_url || startData.dataset_url || null,
    cached_profiles_count:
      typeof pollData.cached_profiles_count === "number"
        ? pollData.cached_profiles_count
        : startData.cached_profiles_count,
  };
}

async function handleAnalyze(event) {
  event.preventDefault();
  clearError();
  syncSavedToken();

  const urls = parseUrls(el.urlsInput.value);
  if (urls.length === 0) {
    showError("Please enter at least one LinkedIn profile URL.");
    return;
  }

  const apifyToken = el.apifyToken.value.trim();
  setLoading(true, "Checking cache & starting...");

  try {
    const startRes = await fetch("/api/analyze-start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        urls,
        apify_token: apifyToken,
        scrape_company: el.scrapeCompany.checked,
        find_contacts: el.findContacts.checked,
        contact_compass_token: el.compassToken.value.trim(),
        bypass_cache: el.bypassCache.checked,
      }),
    });

    const startData = await startRes.json();
    if (!startRes.ok) {
      throw new Error(startData.detail || "Failed to start profile analysis.");
    }

    // All requested URLs were served from cache!
    if (!startData.run_id) {
      renderResults(
        mergeOrderedResults(startData, {
          scraped_profiles: [],
          flattened_scraped_profiles: [],
          missing_urls: [],
        })
      );
      return;
    }

    // Show cached hits immediately if there's a partial cache hit
    if ((startData.cached_profiles || []).length > 0) {
      renderResults(
        mergeOrderedResults(startData, {
          scraped_profiles: [],
          flattened_scraped_profiles: [],
          missing_urls: [],
          dataset_url: startData.dataset_url,
        })
      );
    }

    const startedAt = Date.now();
    while (true) {
      const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
      setLoading(true, `Scraping via Apify (${elapsedSec}s)...`);

      if (Date.now() - startedAt > MAX_POLL_WAIT_MS) {
        throw new Error(
          "Timed out waiting for Apify run to finish. Check your run in Apify Console."
        );
      }

      await sleep(POLL_INTERVAL_MS);

      const statusRes = await fetch("/api/analyze-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          run_id: startData.run_id,
          uncached_urls: startData.uncached_urls,
          apify_token: apifyToken,
        }),
      });

      const pollData = await statusRes.json();
      if (!statusRes.ok) {
        throw new Error(pollData.detail || "Failed while polling Apify run status.");
      }

      if (pollData.status === "SUCCEEDED") {
        renderResults(mergeOrderedResults(startData, pollData));
        break;
      }
    }
  } catch (err) {
    showError(err.message);
  } finally {
    setLoading(false);
  }
}

async function handleDownloadCsv() {
  if (!state.lastResult || !state.lastResult.profiles.length) return;
  const res = await fetch("/api/export-csv", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profiles: state.lastResult.profiles }),
  });
  if (!res.ok) {
    showError("Failed to generate CSV file.");
    return;
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "linkedin_profiles.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function handleDownloadJson() {
  if (!state.lastResult || !state.lastResult.profiles.length) return;
  const rawList = state.lastResult.profiles.map((p) => p.data);
  const blob = new Blob([JSON.stringify(rawList, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "linkedin_profiles.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function loadCacheTable() {
  const res = await fetch("/api/cache");
  const data = await res.json();
  el.cacheSection.classList.remove("hidden");
  el.cacheTbody.innerHTML = "";
  el.cacheCountPill.textContent = `Cached: ${data.count}`;

  if (data.count === 0) {
    el.cacheTbody.innerHTML = '<tr><td colspan="5" class="muted">Cache is currently empty.</td></tr>';
    return;
  }

  data.profiles.forEach((item, idx) => {
    const flat = data.flattened_profiles[idx] || {};
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><a href="${escapeHtml(item.normalized_url)}" target="_blank" rel="noopener noreferrer" class="text-link">${escapeHtml(item.normalized_url)}</a></td>
      <td>${escapeHtml(flat.full_name || "—")}</td>
      <td>${escapeHtml(flat.headline || "—")}</td>
      <td>${escapeHtml(item.fetched_at)}</td>
      <td><button type="button" class="btn btn-danger btn-sm del-cache-btn">Remove</button></td>
    `;
    tr.querySelector(".del-cache-btn").addEventListener("click", async () => {
      await fetch(`/api/cache?url=${encodeURIComponent(item.normalized_url)}`, { method: "DELETE" });
      await loadCacheTable();
    });
    el.cacheTbody.appendChild(tr);
  });
}

el.toggleTokenBtn.addEventListener("click", () => {
  const isPass = el.apifyToken.type === "password";
  el.apifyToken.type = isPass ? "text" : "password";
  el.toggleTokenBtn.textContent = isPass ? "Hide" : "Show";
});

el.verifyTokenBtn.addEventListener("click", handleVerifyToken);
el.rememberToken.addEventListener("change", syncSavedToken);
el.apifyToken.addEventListener("input", () => {
  el.tokenVerifyStatus.textContent = "";
  syncSavedToken();
});
el.forgetTokenBtn.addEventListener("click", () => {
  localStorage.removeItem(STORAGE_KEY);
  el.apifyToken.value = "";
  el.rememberToken.checked = false;
  el.forgetTokenBtn.classList.add("hidden");
  el.tokenVerifyStatus.textContent = "Saved token removed from browser.";
  el.tokenVerifyStatus.className = "muted";
});

el.findContacts.addEventListener("change", () => {
  el.compassGroup.classList.toggle("hidden", !el.findContacts.checked);
});

el.sampleBtn.addEventListener("click", () => {
  el.urlsInput.value = [
    "https://www.linkedin.com/in/williamhgates/",
    "https://www.linkedin.com/in/satyanadella/",
    "https://www.linkedin.com/in/sundarpichai",
  ].join("\n");
  updateUrlCountHint();
});

el.urlFileInput.addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  const matches = text.match(/https?:\/\/(?:[\w-]+\.)?linkedin\.com\/in\/[^\s,"';<>]+/gi) || [];
  if (matches.length === 0) {
    showError("No LinkedIn profile URLs found in the uploaded file.");
    return;
  }
  clearError();
  el.urlsInput.value = Array.from(new Set(matches)).join("\n");
  updateUrlCountHint();
});

el.urlsInput.addEventListener("input", updateUrlCountHint);
el.analyzeForm.addEventListener("submit", handleAnalyze);
el.downloadCsvBtn.addEventListener("click", handleDownloadCsv);
el.downloadJsonBtn.addEventListener("click", handleDownloadJson);
el.loadCacheBtn.addEventListener("click", loadCacheTable);
el.closeCacheBtn.addEventListener("click", () => el.cacheSection.classList.add("hidden"));
el.clearCacheBtn.addEventListener("click", async () => {
  await fetch("/api/cache", { method: "DELETE" });
  await loadCacheTable();
});
el.closeModalBtn.addEventListener("click", () => el.detailModal.classList.add("hidden"));
el.detailModal.addEventListener("click", (e) => {
  if (e.target === el.detailModal) el.detailModal.classList.add("hidden");
});

loadSavedToken();
fetchHealth();
updateUrlCountHint();
