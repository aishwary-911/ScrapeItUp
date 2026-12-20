const STORAGE_KEY = "scrapeitup_apify_token";
const CONSENT_KEY = "scrapeitup_storage_notice_ack";
const POLL_INTERVAL_MS = 2500;
const MAX_POLL_WAIT_MS = 180000;
const HOLD_CLEAR_MS = 1200;

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  lastResult: null,
  health: null,
  user: null,
  authMode: "login",
  activeModalRaw: null,
  toastTimer: null,
  isAnalyzing: false,
};

const el = {
  tokenStatusPill: document.getElementById("token-status-pill"),
  dbStatusPill: document.getElementById("db-status-pill"),
  cacheCountPill: document.getElementById("cache-count-pill"),
  limitPill: document.getElementById("limit-pill"),
  authLoggedOut: document.getElementById("auth-logged-out"),
  authLoggedIn: document.getElementById("auth-logged-in"),
  tabLogin: document.getElementById("tab-login"),
  tabRegister: document.getElementById("tab-register"),
  authForm: document.getElementById("auth-form"),
  authEmail: document.getElementById("auth-email"),
  authPassword: document.getElementById("auth-password"),
  authSubmitBtn: document.getElementById("auth-submit-btn"),
  authError: document.getElementById("auth-error"),
  signedInEmail: document.getElementById("signed-in-email"),
  logoutBtn: document.getElementById("logout-btn"),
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
  skeletonLoader: document.getElementById("skeleton-loader"),
  resultsSection: document.getElementById("results-section"),
  runSummary: document.getElementById("run-summary"),
  datasetLink: document.getElementById("dataset-link"),
  resultsTbody: document.getElementById("results-tbody"),
  downloadCsvBtn: document.getElementById("download-csv-btn"),
  downloadJsonBtn: document.getElementById("download-json-btn"),
  loadCacheBtn: document.getElementById("load-cache-btn"),
  cacheSection: document.getElementById("cache-section"),
  cacheEmpty: document.getElementById("cache-empty"),
  cacheTableWrap: document.getElementById("cache-table-wrap"),
  cacheTbody: document.getElementById("cache-tbody"),
  clearCacheBtn: document.getElementById("clear-cache-btn"),
  clearHoldProgress: document.getElementById("clear-hold-progress"),
  clearCacheLabel: document.getElementById("clear-cache-label"),
  closeCacheBtn: document.getElementById("close-cache-btn"),
  detailModal: document.getElementById("detail-modal"),
  modalTitle: document.getElementById("modal-title"),
  modalBody: document.getElementById("modal-body"),
  copyJsonBtn: document.getElementById("copy-json-btn"),
  closeModalBtn: document.getElementById("close-modal-btn"),
  toast: document.getElementById("toast"),
  consentBanner: document.getElementById("consent-banner"),
  consentAcceptBtn: document.getElementById("consent-accept-btn"),
  heroPreviewCard: document.getElementById("hero-preview-card"),
  glassLens: document.getElementById("glass-lens"),
  steps: [
    document.getElementById("step-1"),
    document.getElementById("step-2"),
    document.getElementById("step-3"),
    document.getElementById("step-4"),
  ],
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeHttpUrl(rawUrl, fallback = "#") {
  if (!rawUrl || typeof rawUrl !== "string") return fallback;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
  } catch {
    // reject malformed or non-HTTP(S) URIs such as javascript:
  }
  return fallback;
}

function showToast(message) {
  if (!el.toast) return;
  el.toast.textContent = message;
  el.toast.classList.add("is-visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    el.toast.classList.remove("is-visible");
  }, 3000);
}

function shakeElement(target) {
  if (!target || reducedMotion) return;
  target.classList.remove("shake");
  void target.offsetWidth;
  target.classList.add("shake");
}

function updateAuthUI(user) {
  state.user = user || null;
  const signedIn = Boolean(state.user);
  el.authLoggedOut.classList.toggle("hidden", signedIn);
  el.authLoggedIn.classList.toggle("hidden", !signedIn);
  if (signedIn) {
    el.signedInEmail.textContent = state.user.email;
    el.authError.classList.add("hidden");
  }
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isLogin = mode === "login";
  el.tabLogin.classList.toggle("is-active", isLogin);
  el.tabRegister.classList.toggle("is-active", !isLogin);
  el.tabLogin.setAttribute("aria-selected", String(isLogin));
  el.tabRegister.setAttribute("aria-selected", String(!isLogin));
  el.authSubmitBtn.textContent = isLogin ? "Sign in" : "Create account";
  el.authPassword.setAttribute("autocomplete", isLogin ? "current-password" : "new-password");
  el.authError.classList.add("hidden");
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  el.authError.classList.add("hidden");

  const email = el.authEmail.value.trim();
  const password = el.authPassword.value;
  if (!email || !password) {
    el.authError.textContent = "Enter both email and password.";
    el.authError.classList.remove("hidden");
    shakeElement(el.authForm);
    return;
  }

  el.authSubmitBtn.disabled = true;
  try {
    const action = state.authMode === "register" ? "register" : "login";
    const res = await fetch(`/api/auth?action=${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || "Authentication failed.");
    }
    el.authPassword.value = "";
    updateAuthUI(data.user);
    await fetchHealth();
    showToast(action === "register" ? "Account created and signed in" : "Signed in");
  } catch (err) {
    el.authError.textContent = err.message;
    el.authError.classList.remove("hidden");
    shakeElement(el.authForm);
  } finally {
    el.authSubmitBtn.disabled = false;
  }
}

async function handleLogout() {
  await fetch("/api/auth?action=logout", { method: "POST" });
  updateAuthUI(null);
  el.cacheSection.classList.add("hidden");
  el.resultsSection.classList.add("hidden");
  state.lastResult = null;
  await fetchHealth();
  showToast("Signed out");
}

function updateStepper() {
  const hasToken =
    Boolean(el.apifyToken.value.trim()) ||
    Boolean(state.health?.server_token_configured);
  const hasUrls = parseUrls(el.urlsInput.value).some((u) =>
    /linkedin\.com\/in\/[^/?#]+/i.test(u)
  );
  const hasResults = Boolean(state.lastResult?.profiles?.length);

  let activeIndex = 0;
  if (hasToken) activeIndex = 1;
  if (hasToken && hasUrls) activeIndex = 2;
  if (state.isAnalyzing) activeIndex = 2;
  if (hasResults && !state.isAnalyzing) activeIndex = 3;

  el.steps.forEach((stepEl, idx) => {
    if (!stepEl) return;
    stepEl.classList.toggle("is-done", idx < activeIndex || (idx === 3 && hasResults && !state.isAnalyzing));
    stepEl.classList.toggle("is-active", idx === activeIndex && !(idx === 3 && hasResults && !state.isAnalyzing));
  });
}

function initHeroInteractions() {
  const card = el.heroPreviewCard;
  const lens = el.glassLens;
  if (!card) return;

  if (!reducedMotion && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    let rafId = null;
    card.addEventListener("pointermove", (e) => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const rect = card.getBoundingClientRect();
        const xPct = ((e.clientX - rect.left) / rect.width) * 100;
        const yPct = ((e.clientY - rect.top) / rect.height) * 100;
        const tiltY = ((e.clientX - rect.left) / rect.width - 0.5) * 6;
        const tiltX = -((e.clientY - rect.top) / rect.height - 0.5) * 6;
        card.style.setProperty("--mx", `${xPct.toFixed(1)}%`);
        card.style.setProperty("--my", `${yPct.toFixed(1)}%`);
        card.style.transform = `rotateX(${tiltX.toFixed(2)}deg) rotateY(${tiltY.toFixed(2)}deg)`;
      });
    });

    card.addEventListener("pointerleave", () => {
      card.style.transform = "rotateX(0deg) rotateY(0deg)";
    });
  }

  if (lens) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let offsetX = 0;
    let offsetY = 0;

    lens.addEventListener("pointerdown", (e) => {
      dragging = true;
      startX = e.clientX - offsetX;
      startY = e.clientY - offsetY;
      lens.setPointerCapture(e.pointerId);
    });

    lens.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const cardRect = card.getBoundingClientRect();
      const maxX = cardRect.width * 0.45;
      const maxY = cardRect.height * 0.55;
      offsetX = Math.max(-maxX, Math.min(20, e.clientX - startX));
      offsetY = Math.max(-maxY, Math.min(12, e.clientY - startY));
      lens.style.transform = `translate3d(${offsetX}px, ${offsetY}px, 0)`;
    });

    const endDrag = () => {
      dragging = false;
    };
    lens.addEventListener("pointerup", endDrag);
    lens.addEventListener("pointercancel", endDrag);
  }
}

function initConsentBanner() {
  if (!el.consentBanner) return;
  if (!localStorage.getItem(CONSENT_KEY)) {
    el.consentBanner.classList.remove("hidden");
  }
  el.consentAcceptBtn?.addEventListener("click", () => {
    localStorage.setItem(CONSENT_KEY, "1");
    el.consentBanner.classList.add("hidden");
  });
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
  updateStepper();
}

function parseUrls(rawText) {
  return rawText
    .split(/[\r\n,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function updateUrlCountHint() {
  const tokens = parseUrls(el.urlsInput.value);
  const validCount = tokens.filter((u) => /linkedin\.com\/in\/[^/?#]+/i.test(u)).length;
  const invalidCount = tokens.length - validCount;
  if (tokens.length === 0) {
    el.urlCountHint.textContent = "0 profile URLs detected";
  } else if (invalidCount > 0) {
    el.urlCountHint.textContent = `${validCount} valid · ${invalidCount} invalid`;
  } else {
    el.urlCountHint.textContent = `${validCount} profile URL${validCount === 1 ? "" : "s"} ready`;
  }
  updateStepper();
}

function showError(message, targetEl = null) {
  el.errorBanner.textContent = message;
  el.errorBanner.classList.remove("hidden");
  if (targetEl) {
    shakeElement(targetEl);
    targetEl.focus();
  }
}

function clearError() {
  el.errorBanner.textContent = "";
  el.errorBanner.classList.add("hidden");
}

function setLoading(loading, label = "Extracting…") {
  state.isAnalyzing = loading;
  el.analyzeBtn.disabled = loading;
  el.analyzeSpinner.classList.toggle("hidden", !loading);
  el.analyzeBtnText.textContent = loading ? label : "Extract profiles";
  updateStepper();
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
    updateAuthUI(data.user);

    el.cacheCountPill.textContent = `Cached: ${data.cached_profiles_count}`;
    el.limitPill.textContent = `Limit: ${data.max_urls_per_run} / run`;

    if (data.database_backend === "supabase_rest" || data.database_backend === "supabase_postgres") {
      el.dbStatusPill.textContent = "DB: Supabase";
      el.dbStatusPill.className = "pill pill-accent";
    } else if (data.database_backend === "memory_dev") {
      el.dbStatusPill.textContent = "DB: Local Dev";
      el.dbStatusPill.className = "pill";
    } else {
      el.dbStatusPill.textContent = "DB: Not Configured";
      el.dbStatusPill.className = "pill pill-warn";
    }

    if (data.server_token_configured) {
      el.tokenStatusPill.textContent = "BYOK + Fallback";
      el.tokenStatusPill.className = "pill";
      el.tokenOptionalHint.textContent = "(optional — overrides fallback token)";
    } else {
      el.tokenStatusPill.textContent = "BYOK Mode";
      el.tokenStatusPill.className = "pill pill-warn";
      el.tokenOptionalHint.textContent = "(required for uncached profiles)";
    }
    updateStepper();
  } catch {
    el.tokenStatusPill.textContent = "API offline";
    el.tokenStatusPill.className = "pill pill-warn";
  }
}

async function handleVerifyToken() {
  if (!state.user) {
    showError("Sign in above before verifying your Apify token.", el.authEmail);
    return;
  }
  const token = el.apifyToken.value.trim();
  if (!token) {
    el.tokenVerifyStatus.textContent = "Paste an Apify token first.";
    el.tokenVerifyStatus.className = "status-err";
    shakeElement(el.apifyToken);
    el.apifyToken.focus();
    return;
  }

  el.verifyTokenBtn.disabled = true;
  el.tokenVerifyStatus.textContent = "Verifying…";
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
    el.tokenVerifyStatus.textContent = `Verified: @${data.username || "user"}${planLabel}`;
    el.tokenVerifyStatus.className = "status-ok";
    syncSavedToken();
    showToast("Apify token verified");
  } catch (err) {
    el.tokenVerifyStatus.textContent = err.message;
    el.tokenVerifyStatus.className = "status-err";
    shakeElement(el.apifyToken);
  } finally {
    el.verifyTokenBtn.disabled = false;
  }
}

function openDetailModal(title, flatProfile, rawProfile) {
  state.activeModalRaw = rawProfile;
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
  el.detailModal.removeAttribute("inert");
  el.detailModal.classList.add("is-open");
  el.closeModalBtn.focus();
}

function closeDetailModal() {
  el.detailModal.classList.remove("is-open");
  el.detailModal.setAttribute("inert", "");
}

function renderResults(result) {
  state.lastResult = result;
  el.resultsSection.classList.remove("hidden");

  const summaryParts = [
    `${result.profiles.length} profile${result.profiles.length === 1 ? "" : "s"} ready`,
    `${result.cached_count} from cache ($0)`,
    `${result.scraped_count} via Apify`,
  ];
  if (result.missing_urls && result.missing_urls.length > 0) {
    summaryParts.push(`${result.missing_urls.length} returned no data`);
  }
  el.runSummary.textContent = summaryParts.join(" · ");

  const safeDatasetUrl = sanitizeHttpUrl(result.dataset_url, "");
  if (safeDatasetUrl) {
    el.datasetLink.href = safeDatasetUrl;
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

    const followersText = flat.followers
      ? Number(flat.followers).toLocaleString("en-US")
      : "—";

    const safeProfileUrl = sanitizeHttpUrl(
      flat.profile_url,
      sanitizeHttpUrl(profile.normalized_url, "#")
    );

    tr.innerHTML = `
      <td>
        <strong>${escapeHtml(flat.full_name || profile.slug || "Unknown")}</strong><br />
        <a href="${escapeHtml(safeProfileUrl)}" target="_blank" rel="noopener noreferrer" class="text-link">LinkedIn profile</a>
      </td>
      <td>${escapeHtml(flat.headline || "—")}</td>
      <td>${escapeHtml(roleCompany || "—")}</td>
      <td>${escapeHtml(flat.location || flat.country || "—")}</td>
      <td class="num">${escapeHtml(followersText)}</td>
      <td>${sourceBadge}</td>
      <td><button type="button" class="btn btn-ghost btn-sm inspect-btn">View all</button></td>
    `;
    tr.querySelector(".inspect-btn").addEventListener("click", () => {
      openDetailModal(flat.full_name || profile.normalized_url, flat, profile.data);
    });
    el.resultsTbody.appendChild(tr);
  });

  if (typeof result.cached_profiles_count === "number") {
    el.cacheCountPill.textContent = `Cached: ${result.cached_profiles_count}`;
  }
  updateStepper();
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

  if (!state.user) {
    showError("Sign in above before extracting LinkedIn profiles.", el.authEmail);
    return;
  }

  const urls = parseUrls(el.urlsInput.value);
  if (urls.length === 0) {
    showError("Paste at least one LinkedIn profile URL to extract.", el.urlsInput);
    return;
  }

  const apifyToken = el.apifyToken.value.trim();
  setLoading(true, "Checking cache…");

  const skeletonTimer = setTimeout(() => {
    if (state.isAnalyzing) {
      el.skeletonLoader.classList.remove("hidden");
    }
  }, 320);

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
      const target = /BYOK|token/i.test(startData.detail || "") ? el.apifyToken : el.urlsInput;
      throw Object.assign(new Error(startData.detail || "Failed to start extraction."), { target });
    }

    if (!startData.run_id) {
      renderResults(
        mergeOrderedResults(startData, {
          scraped_profiles: [],
          flattened_scraped_profiles: [],
          missing_urls: [],
        })
      );
      showToast("Served from cache ($0)");
      return;
    }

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
      setLoading(true, `Scraping via Apify (${elapsedSec}s)…`);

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
        throw new Error(pollData.detail || "Failed while checking Apify run status.");
      }

      if (pollData.status === "SUCCEEDED") {
        renderResults(mergeOrderedResults(startData, pollData));
        showToast("Profiles extracted and cached");
        break;
      }
    }
  } catch (err) {
    showError(err.message, err.target || null);
  } finally {
    clearTimeout(skeletonTimer);
    el.skeletonLoader.classList.add("hidden");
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
  showToast("CSV downloaded");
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
  showToast("JSON downloaded");
}

async function loadCacheTable() {
  if (!state.user) {
    showError("Sign in above to browse your saved profile cache.", el.authEmail);
    return;
  }
  const res = await fetch("/api/cache");
  const data = await res.json();
  if (!res.ok) {
    showError(data.detail || "Unable to load cache.");
    return;
  }
  el.cacheSection.classList.remove("hidden");
  el.cacheTbody.innerHTML = "";
  el.cacheCountPill.textContent = `Cached: ${data.count}`;

  const isEmpty = data.count === 0;
  el.cacheEmpty.classList.toggle("hidden", !isEmpty);
  el.cacheTableWrap.classList.toggle("hidden", isEmpty);
  if (isEmpty) return;

  data.profiles.forEach((item, idx) => {
    const flat = data.flattened_profiles[idx] || {};
    const safeUrl = sanitizeHttpUrl(item.normalized_url, "#");
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="text-link">${escapeHtml(safeUrl)}</a></td>
      <td>${escapeHtml(flat.full_name || "—")}</td>
      <td>${escapeHtml(flat.headline || "—")}</td>
      <td class="tabular">${escapeHtml(item.fetched_at.slice(0, 19).replace("T", " "))}</td>
      <td><button type="button" class="btn btn-danger btn-sm del-cache-btn">Remove</button></td>
    `;
    tr.querySelector(".del-cache-btn").addEventListener("click", async () => {
      await fetch(`/api/cache?url=${encodeURIComponent(item.normalized_url)}`, { method: "DELETE" });
      showToast("Removed from your cache");
      await loadCacheTable();
    });
    el.cacheTbody.appendChild(tr);
  });
}

function initHoldToClear() {
  const btn = el.clearCacheBtn;
  const bar = el.clearHoldProgress;
  const label = el.clearCacheLabel;
  if (!btn || !bar || !label) return;

  let timer = null;

  const cancelHold = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    bar.style.transition = "transform 150ms ease";
    bar.style.transform = "scaleX(0)";
    label.textContent = "Hold to clear cache";
  };

  const executeClear = async () => {
    timer = null;
    bar.style.transform = "scaleX(0)";
    label.textContent = "Clearing…";
    await fetch("/api/cache", { method: "DELETE" });
    label.textContent = "Hold to clear cache";
    showToast("Your saved cache cleared");
    await loadCacheTable();
  };

  btn.addEventListener("pointerdown", () => {
    bar.style.transition = `transform ${HOLD_CLEAR_MS}ms linear`;
    bar.style.transform = "scaleX(1)";
    label.textContent = "Keep holding…";
    timer = setTimeout(executeClear, HOLD_CLEAR_MS);
  });

  btn.addEventListener("pointerup", cancelHold);
  btn.addEventListener("pointerleave", cancelHold);
  btn.addEventListener("pointercancel", cancelHold);

  btn.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!timer) {
        bar.style.transition = `transform ${HOLD_CLEAR_MS}ms linear`;
        bar.style.transform = "scaleX(1)";
        label.textContent = "Clearing…";
        timer = setTimeout(executeClear, HOLD_CLEAR_MS);
      }
    }
  });
  btn.addEventListener("keyup", (e) => {
    if (e.key === "Enter" || e.key === " ") cancelHold();
  });
}

el.tabLogin.addEventListener("click", () => setAuthMode("login"));
el.tabRegister.addEventListener("click", () => setAuthMode("register"));
el.authForm.addEventListener("submit", handleAuthSubmit);
el.logoutBtn.addEventListener("click", handleLogout);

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
  el.tokenVerifyStatus.textContent = "Saved token removed.";
  el.tokenVerifyStatus.className = "muted";
  updateStepper();
  showToast("Token forgotten");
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
  showToast("Sample URLs loaded");
});

el.urlFileInput.addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  const matches = text.match(/https?:\/\/(?:[\w-]+\.)?linkedin\.com\/in\/[^\s,"';<>]+/gi) || [];
  if (matches.length === 0) {
    showError("No LinkedIn profile URLs found in the uploaded file.", el.urlsInput);
    return;
  }
  clearError();
  el.urlsInput.value = Array.from(new Set(matches)).join("\n");
  updateUrlCountHint();
  showToast(`Imported ${Array.from(new Set(matches)).length} URL(s)`);
});

el.urlsInput.addEventListener("input", updateUrlCountHint);
el.analyzeForm.addEventListener("submit", handleAnalyze);
el.downloadCsvBtn.addEventListener("click", handleDownloadCsv);
el.downloadJsonBtn.addEventListener("click", handleDownloadJson);
el.loadCacheBtn.addEventListener("click", loadCacheTable);
el.closeCacheBtn.addEventListener("click", () => el.cacheSection.classList.add("hidden"));
el.closeModalBtn.addEventListener("click", closeDetailModal);
el.copyJsonBtn.addEventListener("click", async () => {
  if (!state.activeModalRaw) return;
  await navigator.clipboard.writeText(JSON.stringify(state.activeModalRaw, null, 2));
  showToast("Copied profile JSON");
});
el.detailModal.addEventListener("click", (e) => {
  if (e.target === el.detailModal) closeDetailModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && el.detailModal.classList.contains("is-open")) {
    closeDetailModal();
  }
});

initHeroInteractions();
initConsentBanner();
initHoldToClear();
loadSavedToken();
fetchHealth();
updateUrlCountHint();
