const STORAGE_KEY = "scrapeitup_apify_token";
const POLL_INTERVAL_MS = 2500;
const MAX_POLL_WAIT_MS = 180000;
const HOLD_CLEAR_MS = 1200;

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  lastResult: null,
  health: null,
  user: null,
  activeModalRaw: null,
  toastTimer: null,
  isAnalyzing: false,
  inputMetaByUrl: {},
};

const el = {
  headerUserControls: document.getElementById("header-user-controls"),
  headerUserEmail: document.getElementById("header-user-email"),
  cacheCountPill: document.getElementById("cache-count-pill"),
  logoutBtn: document.getElementById("logout-btn"),
  authGate: document.getElementById("auth-gate"),
  workbench: document.getElementById("workbench"),
  authForm: document.getElementById("auth-form"),
  authEmail: document.getElementById("auth-email"),
  authPassword: document.getElementById("auth-password"),
  authSubmitBtn: document.getElementById("auth-submit-btn"),
  authError: document.getElementById("auth-error"),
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
  downloadXlsxBtn: document.getElementById("download-xlsx-btn"),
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
    // reject non-HTTP(S) URIs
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

function applyAuthGate(user) {
  state.user = user || null;
  const signedIn = Boolean(state.user);

  el.authGate.classList.toggle("hidden", signedIn);
  el.workbench.classList.toggle("hidden", !signedIn);
  el.headerUserControls.classList.toggle("hidden", !signedIn);

  if (signedIn) {
    el.headerUserEmail.textContent = state.user.email;
    el.authError.classList.add("hidden");
  } else {
    el.resultsSection.classList.add("hidden");
    el.cacheSection.classList.add("hidden");
    state.lastResult = null;
  }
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
    const res = await fetch("/api/auth?action=login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || "Sign in failed.");
    }
    el.authPassword.value = "";
    state.health = {
      ...(state.health || {}),
      authenticated: true,
      user: data.user,
      cached_profiles_count:
        typeof data.cached_profiles_count === "number" ? data.cached_profiles_count : 0,
      server_token_configured: Boolean(data.server_token_configured),
    };
    applyAuthGate(data.user);
    el.cacheCountPill.textContent = `Saved: ${state.health.cached_profiles_count}`;
    el.tokenOptionalHint.textContent = state.health.server_token_configured
      ? "(optional)"
      : "(required for uncached profiles)";
    updateStepper();
    showToast("Signed in");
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
  sessionStorage.removeItem(STORAGE_KEY);
  el.apifyToken.value = "";
  el.rememberToken.checked = false;
  el.forgetTokenBtn.classList.add("hidden");
  el.tokenVerifyStatus.textContent = "";
  el.authEmail.value = "";
  el.authPassword.value = "";
  applyAuthGate(null);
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

function loadSavedToken() {
  localStorage.removeItem(STORAGE_KEY);
  const saved = sessionStorage.getItem(STORAGE_KEY);
  if (saved) {
    el.apifyToken.value = saved;
    el.rememberToken.checked = true;
    el.forgetTokenBtn.classList.remove("hidden");
  }
}

function syncSavedToken() {
  const token = el.apifyToken.value.trim();
  if (el.rememberToken.checked && token) {
    sessionStorage.setItem(STORAGE_KEY, token);
    el.forgetTokenBtn.classList.remove("hidden");
  } else if (!el.rememberToken.checked) {
    sessionStorage.removeItem(STORAGE_KEY);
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

function createExternalLink(href, label) {
  const a = document.createElement("a");
  a.href = sanitizeHttpUrl(href, "#");
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.className = "text-link";
  a.textContent = label;
  return a;
}

function createTextCell(text, className = "") {
  const td = document.createElement("td");
  if (className) td.className = className;
  td.textContent = text;
  return td;
}

async function fetchHealth() {
  try {
    const res = await fetch("/api/health", {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!res.ok) return;
    const data = await res.json();
    state.health = data;
    applyAuthGate(data.authenticated ? data.user : null);

    if (data.authenticated) {
      el.cacheCountPill.textContent = `Saved: ${data.cached_profiles_count}`;
      el.tokenOptionalHint.textContent = data.server_token_configured
        ? "(optional)"
        : "(required for uncached profiles)";
    }
    updateStepper();
  } catch {
    applyAuthGate(null);
  }
}

async function handleVerifyToken() {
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
    if (res.status === 401 && /sign in/i.test(data.detail || "")) {
      applyAuthGate(null);
      throw new Error(data.detail || "Session expired. Please sign in.");
    }
    if (!res.ok) {
      throw new Error(data.detail || "Invalid Apify token.");
    }
    el.tokenVerifyStatus.textContent = `Verified: @${data.username || "user"}`;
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
  el.modalBody.replaceChildren();

  const grid = document.createElement("div");
  grid.className = "detail-kv";
  for (const [k, v] of Object.entries(flatProfile)) {
    if (v === "") continue;
    const keyDiv = document.createElement("div");
    keyDiv.className = "detail-key";
    keyDiv.textContent = k;
    const valDiv = document.createElement("div");
    valDiv.className = "detail-val";
    valDiv.textContent = String(v);
    grid.append(keyDiv, valDiv);
  }
  el.modalBody.appendChild(grid);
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
    `${result.profiles.length} profile${result.profiles.length === 1 ? "" : "s"}`,
    `${result.cached_count} cached`,
    `${result.scraped_count} extracted`,
  ];
  if (result.missing_urls && result.missing_urls.length > 0) {
    summaryParts.push(`${result.missing_urls.length} missing`);
  }
  el.runSummary.textContent = summaryParts.join(" · ");

  const safeDatasetUrl = sanitizeHttpUrl(result.dataset_url, "");
  if (safeDatasetUrl) {
    el.datasetLink.href = safeDatasetUrl;
    el.datasetLink.classList.remove("hidden");
  } else {
    el.datasetLink.classList.add("hidden");
  }

  el.resultsTbody.replaceChildren();
  result.profiles.forEach((profile, idx) => {
    const serverFlat = result.flattened_profiles[idx] || {};
    const normUrl = String(profile.normalized_url || "").toLowerCase();
    const meta = state.inputMetaByUrl[normUrl] || {};
    const currentCompany = serverFlat["Current Company"] || "";
    const uploadedCompany = meta.company || "";
    const email = meta.email || serverFlat["Email"] || "";
    const companyCol = uploadedCompany || serverFlat["Company"] || currentCompany;
    let scrapStatus = serverFlat["Scrap Status"] || "Scrapped successfully";
    if (uploadedCompany && currentCompany) {
      const nUp = uploadedCompany.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const nCur = currentCompany.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      scrapStatus =
        nUp === nCur || nUp.includes(nCur) || nCur.includes(nUp)
          ? "Uploaded company matches with scrapped company"
          : "Uploaded company does not match scrapped company";
    }

    const rowObj = {
      ...serverFlat,
      "S.no": String(idx + 1),
      Email: email,
      Company: companyCol,
      "Scrap Status": scrapStatus,
    };

    const tr = document.createElement("tr");
    const safeProfileUrl = sanitizeHttpUrl(
      rowObj["Linkedin URL"],
      sanitizeHttpUrl(profile.normalized_url, "#")
    );

    const nameTd = document.createElement("td");
    const nameStrong = document.createElement("strong");
    nameStrong.textContent = rowObj["Full Name"] || profile.slug || "Unknown";
    nameTd.append(nameStrong, document.createElement("br"), createExternalLink(safeProfileUrl, "LinkedIn URL"));

    const statusTd = document.createElement("td");
    const badge = document.createElement("span");
    const matched = /matches|success/i.test(rowObj["Scrap Status"]);
    badge.className = matched ? "badge badge-cache" : "badge badge-apify";
    badge.textContent = rowObj["Scrap Status"];
    statusTd.appendChild(badge);

    const actionTd = document.createElement("td");
    const inspectBtn = document.createElement("button");
    inspectBtn.type = "button";
    inspectBtn.className = "btn btn-ghost btn-sm inspect-btn";
    inspectBtn.textContent = "View all";
    inspectBtn.addEventListener("click", () => {
      openDetailModal(rowObj["Full Name"] || profile.normalized_url, rowObj, profile.data);
    });
    actionTd.appendChild(inspectBtn);

    tr.append(
      createTextCell(rowObj["S.no"], "num"),
      nameTd,
      createTextCell(rowObj["Email"] || "—"),
      createTextCell(rowObj["Designation"] || "—"),
      createTextCell(rowObj["Current Company"] || "—"),
      createTextCell(rowObj["Employees"] || "—", "tabular"),
      createTextCell(rowObj["Experience"] || "---"),
      createTextCell(rowObj["Employment Type"] || "—"),
      createTextCell(rowObj["Industry"] || "—"),
      createTextCell(rowObj["Location"] || "—"),
      statusTd,
      createTextCell(rowObj["Scrapped At"] || "—", "tabular"),
      actionTd
    );
    el.resultsTbody.appendChild(tr);
  });

  if (typeof result.cached_profiles_count === "number") {
    el.cacheCountPill.textContent = `Saved: ${result.cached_profiles_count}`;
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

  const urls = parseUrls(el.urlsInput.value);
  if (urls.length === 0) {
    showError("Paste at least one LinkedIn profile URL.", el.urlsInput);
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
    if (startRes.status === 401) {
      applyAuthGate(null);
      return;
    }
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
      showToast("Loaded from cache");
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
      setLoading(true, `Extracting (${elapsedSec}s)…`);

      if (Date.now() - startedAt > MAX_POLL_WAIT_MS) {
        throw new Error("Timed out waiting for extraction.");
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
      if (statusRes.status === 401) {
        applyAuthGate(null);
        return;
      }
      if (!statusRes.ok) {
        throw new Error(pollData.detail || "Failed while checking run status.");
      }

      if (pollData.status === "SUCCEEDED") {
        renderResults(mergeOrderedResults(startData, pollData));
        showToast("Profiles extracted");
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

async function handleDownloadExport(format = "csv") {
  if (!state.lastResult || !state.lastResult.profiles.length) return;
  const res = await fetch("/api/export-csv", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      format,
      profiles: state.lastResult.profiles,
      input_metadata: state.inputMetaByUrl,
    }),
  });
  if (res.status === 401) {
    applyAuthGate(null);
    return;
  }
  if (!res.ok) {
    showError(`Failed to generate ${format.toUpperCase()} file.`);
    return;
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = format === "xlsx" ? "linkedin_profiles.xlsx" : "linkedin_profiles.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(format === "xlsx" ? "Excel (.xlsx) downloaded" : "CSV downloaded");
}

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function normalizeUrlClient(rawUrl) {
  const m = String(rawUrl || "").match(/linkedin\.com\/in\/([^/?#,\s"';<>]+)/i);
  return m ? `https://www.linkedin.com/in/${m[1].toLowerCase()}` : "";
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
  const res = await fetch("/api/cache");
  if (res.status === 401) {
    applyAuthGate(null);
    return;
  }
  const data = await res.json();
  if (!res.ok) {
    showError(data.detail || "Unable to load saved history.");
    return;
  }
  el.cacheSection.classList.remove("hidden");
  el.cacheTbody.replaceChildren();
  el.cacheCountPill.textContent = `Saved: ${data.count}`;

  const isEmpty = data.count === 0;
  el.cacheEmpty.classList.toggle("hidden", !isEmpty);
  el.cacheTableWrap.classList.toggle("hidden", isEmpty);
  if (isEmpty) return;

  data.profiles.forEach((item, idx) => {
    const flat = data.flattened_profiles[idx] || {};
    const safeUrl = sanitizeHttpUrl(item.normalized_url, "#");
    const tr = document.createElement("tr");

    const urlTd = document.createElement("td");
    urlTd.appendChild(createExternalLink(safeUrl, safeUrl));

    const actionTd = document.createElement("td");
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger btn-sm del-cache-btn";
    delBtn.textContent = "Remove";
    delBtn.addEventListener("click", async () => {
      await fetch(`/api/cache?url=${encodeURIComponent(item.normalized_url)}`, { method: "DELETE" });
      showToast("Removed from history");
      await loadCacheTable();
    });
    actionTd.appendChild(delBtn);

    tr.append(
      urlTd,
      createTextCell(flat["Full Name"] || "—"),
      createTextCell(flat["Designation"] || "—"),
      createTextCell(flat["Current Company"] || "—"),
      createTextCell(flat["Scrapped At"] || "—", "tabular"),
      actionTd
    );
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
    label.textContent = "Hold to clear";
  };

  const executeClear = async () => {
    timer = null;
    bar.style.transform = "scaleX(0)";
    label.textContent = "Clearing…";
    await fetch("/api/cache", { method: "DELETE" });
    label.textContent = "Hold to clear";
    showToast("Saved history cleared");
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
  sessionStorage.removeItem(STORAGE_KEY);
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
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const extractedUrls = [];
  const metaMap = {};

  if (file.name.toLowerCase().endsWith(".csv") && lines.length >= 2) {
    const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase().trim());
    const idxOf = (...names) => headers.findIndex((h) => names.includes(h));
    const urlIdx = idxOf("linkedin url", "linkedin_url", "profile url", "url", "linkedin");
    const emailIdx = idxOf("email", "work email", "email address");
    const firstIdx = idxOf("first name", "firstname", "first_name");
    const lastIdx = idxOf("last name", "lastname", "last_name");
    const compIdx = idxOf("company", "company name", "current company");

    if (urlIdx !== -1) {
      for (let r = 1; r < lines.length; r += 1) {
        const cols = parseCsvLine(lines[r]);
        const norm = normalizeUrlClient(cols[urlIdx]);
        if (!norm) continue;
        extractedUrls.push(norm);
        metaMap[norm] = {
          email: emailIdx >= 0 ? cols[emailIdx] || "" : "",
          firstName: firstIdx >= 0 ? cols[firstIdx] || "" : "",
          lastName: lastIdx >= 0 ? cols[lastIdx] || "" : "",
          company: compIdx >= 0 ? cols[compIdx] || "" : "",
        };
      }
    }
  }

  if (extractedUrls.length === 0) {
    const matches = text.match(/https?:\/\/(?:[\w-]+\.)?linkedin\.com\/in\/[^\s,"';<>]+/gi) || [];
    for (const m of matches) {
      const norm = normalizeUrlClient(m);
      if (norm) extractedUrls.push(norm);
    }
  }

  const uniqueUrls = Array.from(new Set(extractedUrls));
  if (uniqueUrls.length === 0) {
    showError("No LinkedIn profile URLs found in the uploaded file.", el.urlsInput);
    return;
  }
  clearError();
  state.inputMetaByUrl = metaMap;
  el.urlsInput.value = uniqueUrls.join("\n");
  updateUrlCountHint();
  showToast(`Imported ${uniqueUrls.length} URL(s)`);
});

el.urlsInput.addEventListener("input", updateUrlCountHint);
el.analyzeForm.addEventListener("submit", handleAnalyze);
el.downloadCsvBtn.addEventListener("click", () => handleDownloadExport("csv"));
if (el.downloadXlsxBtn) {
  el.downloadXlsxBtn.addEventListener("click", () => handleDownloadExport("xlsx"));
}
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

function initPosterLight() {
  const poster = document.getElementById("auth-poster");
  if (!poster || reducedMotion || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    return;
  }
  let rafId = null;
  poster.addEventListener("pointermove", (e) => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      const rect = poster.getBoundingClientRect();
      const xPct = ((e.clientX - rect.left) / rect.width) * 100;
      const yPct = ((e.clientY - rect.top) / rect.height) * 100;
      poster.style.setProperty("--mx", `${xPct.toFixed(1)}%`);
      poster.style.setProperty("--my", `${yPct.toFixed(1)}%`);
    });
  });
}

initPosterLight();
initHoldToClear();
loadSavedToken();
fetchHealth();
updateUrlCountHint();
