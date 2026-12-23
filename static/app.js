const POLL_INTERVAL_MS = 2500;
const MAX_POLL_WAIT_MS = 180000;
const HOLD_CLEAR_MS = 1200;
const THEME_STORAGE_KEY = "scrapeitup_theme";
const TAB_SLOT_KEY = "scrapeitup_tab_slot";

function getTabSlot() {
  return sessionStorage.getItem(TAB_SLOT_KEY) || "";
}

function setTabSlot(role) {
  if (role === "admin" || role === "user" || role === "signed_out") {
    sessionStorage.setItem(TAB_SLOT_KEY, role);
  } else {
    sessionStorage.removeItem(TAB_SLOT_KEY);
  }
}

function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  const slot = getTabSlot();
  if (slot && !headers.has("X-Session-Slot")) {
    headers.set("X-Session-Slot", slot);
  }
  return fetch(url, {
    credentials: "same-origin",
    ...options,
    headers,
  });
}

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  lastResult: null,
  health: null,
  user: null,
  activeView: "workbench", // "workbench" | "admin-keys"
  inputMode: "manual", // "manual" | "upload"
  manualEntries: [], // [{ url, email, firstName, lastName, company }]
  uploadedRows: [], // [{ url, email, firstName, lastName, company }]
  uploadedFileName: "",
  inputMetaByUrl: {},
  adminKeys: [],
  adminUsers: [],
  activeModalRaw: null,
  toastTimer: null,
  isAnalyzing: false,
};

const el = {
  // Header
  headerUserControls: document.getElementById("header-user-controls"),
  navWorkbenchBtn: document.getElementById("nav-workbench-btn"),
  navAdminKeysBtn: document.getElementById("nav-admin-keys-btn"),
  headerUserEmail: document.getElementById("header-user-email"),
  themeToggleBtn: document.getElementById("theme-toggle-btn"),
  cacheCountPill: document.getElementById("cache-count-pill"),
  logoutBtn: document.getElementById("logout-btn"),

  // Auth
  authGate: document.getElementById("auth-gate"),
  authForm: document.getElementById("auth-form"),
  authEmail: document.getElementById("auth-email"),
  authPassword: document.getElementById("auth-password"),
  authSubmitBtn: document.getElementById("auth-submit-btn"),
  authError: document.getElementById("auth-error"),

  // Workbench & Role-Aware Banners
  workbench: document.getElementById("workbench"),
  limitWarningBanner: document.getElementById("limit-warning-banner"),
  limitBannerTitle: document.getElementById("limit-banner-title"),
  limitBannerText: document.getElementById("limit-banner-text"),
  bannerSwitchKeyBtn: document.getElementById("banner-switch-key-btn"),

  adminActiveKeyBar: document.getElementById("admin-active-key-bar"),
  wbActiveKeyName: document.getElementById("wb-active-key-name"),
  wbActiveKeyUsage: document.getElementById("wb-active-key-usage"),
  wbActiveKeyProgress: document.getElementById("wb-active-key-progress"),
  wbSwitchKeyBtn: document.getElementById("wb-switch-key-btn"),
  wbManageKeysBtn: document.getElementById("wb-manage-keys-btn"),

  // Input Mode Tabs
  tabManualBtn: document.getElementById("tab-manual-btn"),
  tabUploadBtn: document.getElementById("tab-upload-btn"),
  panelManual: document.getElementById("panel-manual"),
  panelUpload: document.getElementById("panel-upload"),
  manualParagraphInput: document.getElementById("manual-paragraph-input"),
  clearManualBtn: document.getElementById("clear-manual-btn"),
  manualPreviewWrap: document.getElementById("manual-preview-wrap"),
  manualPreviewTbody: document.getElementById("manual-preview-tbody"),
  sampleBtn: document.getElementById("sample-btn"),
  urlCountHint: document.getElementById("url-count-hint"),

  // Upload
  uploadDropzone: document.getElementById("upload-dropzone"),
  sheetFileInput: document.getElementById("sheet-file-input"),
  clearUploadBtn: document.getElementById("clear-upload-btn"),
  uploadSummary: document.getElementById("upload-summary"),
  uploadSummaryText: document.getElementById("upload-summary-text"),
  uploadSkippedText: document.getElementById("upload-skipped-text"),
  uploadPreviewWrap: document.getElementById("upload-preview-wrap"),
  uploadPreviewTbody: document.getElementById("upload-preview-tbody"),

  // Analyze
  scrapeCompany: document.getElementById("scrape-company"),
  bypassCache: document.getElementById("bypass-cache"),
  analyzeForm: document.getElementById("analyze-form"),
  analyzeBtn: document.getElementById("analyze-btn"),
  analyzeSpinner: document.getElementById("analyze-spinner"),
  analyzeBtnText: document.getElementById("analyze-btn-text"),
  errorBanner: document.getElementById("error-banner"),
  skeletonLoader: document.getElementById("skeleton-loader"),

  // Results
  resultsSection: document.getElementById("results-section"),
  runSummary: document.getElementById("run-summary"),
  resultsTbody: document.getElementById("results-tbody"),
  downloadCsvBtn: document.getElementById("download-csv-btn"),
  downloadXlsxBtn: document.getElementById("download-xlsx-btn"),
  downloadJsonBtn: document.getElementById("download-json-btn"),

  // Exports & History buttons
  exportAllXlsxBtn: document.getElementById("export-all-xlsx-btn"),
  exportAllCacheBtn: document.getElementById("export-all-cache-btn"),
  loadCacheBtn: document.getElementById("load-cache-btn"),
  cacheSection: document.getElementById("cache-section"),
  cacheEmpty: document.getElementById("cache-empty"),
  cacheTableWrap: document.getElementById("cache-table-wrap"),
  cacheTbody: document.getElementById("cache-tbody"),
  clearCacheBtn: document.getElementById("clear-cache-btn"),
  clearHoldProgress: document.getElementById("clear-hold-progress"),
  clearCacheLabel: document.getElementById("clear-cache-label"),
  closeCacheBtn: document.getElementById("close-cache-btn"),

  // Admin API Keys View
  adminKeysView: document.getElementById("admin-keys-view"),
  adminBackWorkbenchBtn: document.getElementById("admin-back-workbench-btn"),
  adminStatTotal: document.getElementById("admin-stat-total"),
  adminStatActive: document.getElementById("admin-stat-active"),
  adminStatMonth: document.getElementById("admin-stat-month"),
  addKeyForm: document.getElementById("add-key-form"),
  newKeyName: document.getElementById("new-key-name"),
  newKeySecret: document.getElementById("new-key-secret"),
  toggleNewKeyBtn: document.getElementById("toggle-new-key-btn"),
  newKeyStartDate: document.getElementById("new-key-start-date"),
  newKeyLimit: document.getElementById("new-key-limit"),
  newKeyActive: document.getElementById("new-key-active"),
  addKeySubmitBtn: document.getElementById("add-key-submit-btn"),
  addKeyError: document.getElementById("add-key-error"),
  refreshKeysBtn: document.getElementById("refresh-keys-btn"),
  adminKeysEmpty: document.getElementById("admin-keys-empty"),
  adminKeysList: document.getElementById("admin-keys-list"),
  refreshUsersBtn: document.getElementById("refresh-users-btn"),
  addUserForm: document.getElementById("add-user-form"),
  newUserEmail: document.getElementById("new-user-email"),
  newUserPassword: document.getElementById("new-user-password"),
  newUserRole: document.getElementById("new-user-role"),
  addUserSubmitBtn: document.getElementById("add-user-submit-btn"),
  addUserError: document.getElementById("add-user-error"),
  adminUsersTbody: document.getElementById("admin-users-tbody"),

  // Modals
  detailModal: document.getElementById("detail-modal"),
  modalTitle: document.getElementById("modal-title"),
  modalBody: document.getElementById("modal-body"),
  copyJsonBtn: document.getElementById("copy-json-btn"),
  closeModalBtn: document.getElementById("close-modal-btn"),

  switchKeyModal: document.getElementById("switch-key-modal"),
  switchKeyBody: document.getElementById("switch-key-body"),
  closeSwitchModalBtn: document.getElementById("close-switch-modal-btn"),

  editKeyModal: document.getElementById("edit-key-modal"),
  closeEditModalBtn: document.getElementById("close-edit-modal-btn"),
  editKeyForm: document.getElementById("edit-key-form"),
  editKeyId: document.getElementById("edit-key-id"),
  editKeyName: document.getElementById("edit-key-name"),
  editKeySecret: document.getElementById("edit-key-secret"),
  editKeyStartDate: document.getElementById("edit-key-start-date"),
  editKeyLimit: document.getElementById("edit-key-limit"),
  editKeySaveBtn: document.getElementById("edit-key-save-btn"),
  editKeyCancelBtn: document.getElementById("edit-key-cancel-btn"),
  editKeyError: document.getElementById("edit-key-error"),

  toast: document.getElementById("toast"),
  steps: [
    document.getElementById("step-1"),
    document.getElementById("step-2"),
    document.getElementById("step-3"),
    document.getElementById("step-4"),
  ],
};

function isAdminUser() {
  return state.user?.role === "admin";
}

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

function normalizeUrlClient(rawUrl) {
  const m = String(rawUrl || "").match(/linkedin\.com\/in\/([^/?#,\s"';<>]+)/i);
  return m ? `https://www.linkedin.com/in/${m[1].toLowerCase()}` : "";
}

function formatNum(n) {
  return Number(n || 0).toLocaleString("en-US");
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

function showError(message, targetEl = null) {
  el.errorBanner.textContent = message;
  el.errorBanner.classList.remove("hidden");
  if (targetEl) {
    shakeElement(targetEl);
    targetEl.focus?.();
  }
}

function clearError() {
  el.errorBanner.textContent = "";
  el.errorBanner.classList.add("hidden");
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

function createTextCell(text, className = "", selectable = false) {
  const td = document.createElement("td");
  const classes = [className, selectable ? "selectable-data" : ""].filter(Boolean).join(" ");
  if (classes) td.className = classes;
  td.textContent = text;
  return td;
}

function buildProgressBar(value, max, extraClass = "") {
  const bar = document.createElement("progress");
  const safeMax = Math.max(1, Number(max) || 5000);
  const safeVal = Math.min(safeMax, Math.max(0, Number(value) || 0));
  bar.className = `usage-progress ${extraClass}`.trim();
  if (safeVal >= safeMax) {
    bar.classList.add("is-full");
  } else if (safeVal >= safeMax * 0.85) {
    bar.classList.add("is-warn");
  }
  bar.max = safeMax;
  bar.value = safeVal;
  bar.setAttribute("aria-label", `${safeVal} of ${safeMax} used`);
  return bar;
}

/* ============================================================
   Role-Aware Quota Banner & Active Key Bar
   ============================================================ */
function updateQuotaUI(payload = null) {
  if (payload) {
    state.health = { ...(state.health || {}), ...payload };
  }
  const h = state.health || {};
  const admin = isAdminUser();
  const limitReached = Boolean(h.extraction_limit_reached);
  const unavailable = Boolean(h.extraction_unavailable);
  const activeKey = admin ? h.active_key_summary || null : null;

  // Header Admin tab visibility
  el.navAdminKeysBtn.classList.toggle("hidden", !admin);

  // Compact Active Key Bar (ADMIN ONLY)
  if (admin && activeKey) {
    el.adminActiveKeyBar.classList.remove("hidden");
    el.wbActiveKeyName.textContent = activeKey.name;
    el.wbActiveKeyUsage.textContent = `${formatNum(activeKey.total_used)} / ${formatNum(activeKey.monthly_limit)}`;
    el.wbActiveKeyProgress.max = Math.max(1, activeKey.monthly_limit);
    el.wbActiveKeyProgress.value = Math.min(activeKey.monthly_limit, activeKey.total_used);
    el.wbActiveKeyProgress.classList.toggle("is-full", activeKey.limit_reached);
    el.wbActiveKeyProgress.classList.toggle("is-warn", activeKey.near_limit);
  } else if (admin && !activeKey) {
    el.adminActiveKeyBar.classList.remove("hidden");
    el.wbActiveKeyName.textContent = "No active key";
    el.wbActiveKeyUsage.textContent = "Add a key to begin";
    el.wbActiveKeyProgress.max = 100;
    el.wbActiveKeyProgress.value = 0;
    el.wbActiveKeyProgress.classList.remove("is-full", "is-warn");
  } else {
    el.adminActiveKeyBar.classList.add("hidden");
  }

  // Warning Banner (Role-aware)
  el.limitWarningBanner.classList.remove("is-near");
  el.bannerSwitchKeyBtn.classList.add("hidden");

  if (limitReached) {
    el.limitWarningBanner.classList.remove("hidden");
    if (admin && activeKey) {
      el.limitBannerTitle.textContent = `Monthly limit reached for "${activeKey.name}"`;
      el.limitBannerText.textContent = `${formatNum(activeKey.total_used)} / ${formatNum(activeKey.monthly_limit)} profiles used. Switch to another API key immediately to avoid penalties.`;
      el.bannerSwitchKeyBtn.classList.remove("hidden");
    } else {
      // Strictly neutral message for normal users (zero provider/key/count leakage)
      el.limitBannerTitle.textContent = "Monthly extraction limit reached";
      el.limitBannerText.textContent = "New extractions are paused. Please contact your administrator to continue.";
    }
  } else if (admin && activeKey && activeKey.near_limit) {
    el.limitWarningBanner.classList.remove("hidden");
    el.limitWarningBanner.classList.add("is-near");
    el.limitBannerTitle.textContent = `Approaching monthly limit for "${activeKey.name}"`;
    el.limitBannerText.textContent = `${formatNum(activeKey.total_used)} / ${formatNum(activeKey.monthly_limit)} used (${activeKey.percent_used}%). ${formatNum(activeKey.remaining)} remaining before pause.`;
    el.bannerSwitchKeyBtn.classList.remove("hidden");
  } else if (unavailable && admin) {
    el.limitWarningBanner.classList.remove("hidden");
    el.limitWarningBanner.classList.add("is-near");
    el.limitBannerTitle.textContent = "No active API key configured";
    el.limitBannerText.textContent = "Open API Keys to add and activate a key before running extractions.";
    el.bannerSwitchKeyBtn.classList.remove("hidden");
  } else if (unavailable && !admin) {
    el.limitWarningBanner.classList.remove("hidden");
    el.limitBannerTitle.textContent = "Service temporarily paused";
    el.limitBannerText.textContent = "Please contact your administrator to enable extractions.";
  } else {
    el.limitWarningBanner.classList.add("hidden");
  }
}

function applyTheme(signedIn) {
  if (!signedIn) {
    document.documentElement.removeAttribute("data-theme");
    return;
  }
  const saved = localStorage.getItem(THEME_STORAGE_KEY) === "dark" ? "dark" : "light";
  if (saved === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
    el.themeToggleBtn.textContent = "Light theme";
    el.themeToggleBtn.setAttribute("aria-pressed", "true");
  } else {
    document.documentElement.removeAttribute("data-theme");
    el.themeToggleBtn.textContent = "Dark theme";
    el.themeToggleBtn.setAttribute("aria-pressed", "false");
  }
}

function toggleTheme() {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  const next = isDark ? "light" : "dark";
  localStorage.setItem(THEME_STORAGE_KEY, next);
  applyTheme(Boolean(state.user));
  showToast(next === "dark" ? "Dark theme enabled" : "Light theme enabled");
}

/* ============================================================
   Navigation & Auth Gate
   ============================================================ */
function setView(viewName) {
  const safeView = viewName === "admin-keys" && isAdminUser() ? "admin-keys" : "workbench";
  state.activeView = safeView;
  el.workbench.classList.toggle("hidden", safeView !== "workbench" || !state.user);
  el.adminKeysView.classList.toggle("hidden", safeView !== "admin-keys" || !state.user);
  el.navWorkbenchBtn.classList.toggle("is-active", safeView === "workbench");
  el.navAdminKeysBtn.classList.toggle("is-active", safeView === "admin-keys");

  if (safeView === "admin-keys") {
    loadAdminKeys();
    loadAdminUsers();
  }
}

function applyAuthGate(user) {
  state.user = user || null;
  const signedIn = Boolean(state.user);

  el.authGate.classList.toggle("hidden", signedIn);
  el.headerUserControls.classList.toggle("hidden", !signedIn);
  applyTheme(signedIn);

  if (signedIn) {
    el.headerUserEmail.textContent = isAdminUser() ? `${state.user.email} (Admin)` : state.user.email;
    el.authError.classList.add("hidden");
    setView("workbench");
    updateQuotaUI();
  } else {
    el.workbench.classList.add("hidden");
    el.adminKeysView.classList.add("hidden");
    el.resultsSection.classList.add("hidden");
    el.cacheSection.classList.add("hidden");
    el.navAdminKeysBtn.classList.add("hidden");
    state.lastResult = null;
    state.adminKeys = [];
    state.adminUsers = [];
  }
}

async function fetchHealth() {
  try {
    const res = await apiFetch("/api/health", {
      cache: "no-store",
    });
    if (!res.ok) return;
    const data = await res.json();
    state.health = data;
    if (data.authenticated && data.user && !getTabSlot()) {
      setTabSlot(data.user.role);
    }
    applyAuthGate(data.authenticated ? data.user : null);
    if (data.authenticated) {
      el.cacheCountPill.textContent = `Saved: ${data.cached_profiles_count}`;
      updateQuotaUI(data);
    }
    updateStepper();
  } catch {
    applyAuthGate(null);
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
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || "Sign in failed.");
    }
    el.authPassword.value = "";
    setTabSlot(data.user?.role);
    state.health = {
      ...(state.health || {}),
      ...data,
    };
    applyAuthGate(data.user);
    el.cacheCountPill.textContent = `Saved: ${data.cached_profiles_count ?? 0}`;
    updateQuotaUI(data);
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
  await apiFetch("/api/auth?action=logout", { method: "POST" });
  setTabSlot("signed_out");
  el.authEmail.value = "";
  el.authPassword.value = "";
  state.inputMetaByUrl = {};
  state.uploadedRows = [];
  state.uploadedFileName = "";
  applyAuthGate(null);
  showToast("Signed out");
}

/* ============================================================
   Input Modes: Smart Paragraph Paste & XLSX/CSV Upload
   ============================================================ */
function setInputMode(mode) {
  state.inputMode = mode === "upload" ? "upload" : "manual";
  const isManual = state.inputMode === "manual";
  el.tabManualBtn.classList.toggle("is-active", isManual);
  el.tabManualBtn.setAttribute("aria-selected", String(isManual));
  el.tabUploadBtn.classList.toggle("is-active", !isManual);
  el.tabUploadBtn.setAttribute("aria-selected", String(!isManual));
  el.panelManual.classList.toggle("hidden", !isManual);
  el.panelUpload.classList.toggle("hidden", isManual);
  clearError();
  updateStepper();
}

const EMAIL_TOKEN_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const LINKEDIN_TOKEN_RE = /(?:https?:\/\/)?(?:[\w-]+\.)?linkedin\.com\/in\/[^/?#\s,"';<>()[\]]+(?:\/[^\s,"';<>()[\]]*)?/gi;

/**
 * Extracts LinkedIn profile URLs and pairs each with the nearest unused email in a line or paragraph.
 */
function parseParagraphInputs(rawText) {
  const text = String(rawText || "");
  if (!text.trim()) return [];

  const tokens = [];
  for (const m of text.matchAll(LINKEDIN_TOKEN_RE)) {
    const norm = normalizeUrlClient(m[0]);
    if (norm) {
      tokens.push({ type: "url", value: norm, start: m.index, end: m.index + m[0].length });
    }
  }
  for (const m of text.matchAll(EMAIL_TOKEN_RE)) {
    tokens.push({ type: "email", value: m[0], start: m.index, end: m.index + m[0].length });
  }
  tokens.sort((a, b) => a.start - b.start);

  const urlIndices = tokens
    .map((t, i) => (t.type === "url" ? i : -1))
    .filter((i) => i !== -1);

  const usedEmailIdx = new Set();
  const seenUrls = new Set();
  const entries = [];

  for (let uPos = 0; uPos < urlIndices.length; uPos += 1) {
    const idx = urlIndices[uPos];
    const urlTok = tokens[idx];
    if (seenUrls.has(urlTok.value)) continue;
    seenUrls.add(urlTok.value);

    const prevBoundary = uPos > 0 ? urlIndices[uPos - 1] : -1;
    const nextBoundary = uPos + 1 < urlIndices.length ? urlIndices[uPos + 1] : tokens.length;

    let chosenEmail = "";
    let bestScore = Number.POSITIVE_INFINITY;
    let bestTokenIdx = -1;

    for (let j = prevBoundary + 1; j < nextBoundary; j += 1) {
      const cand = tokens[j];
      if (cand.type !== "email" || usedEmailIdx.has(j)) continue;
      const sliceBetween =
        cand.start < urlTok.start
          ? text.slice(cand.end, urlTok.start)
          : text.slice(urlTok.end, cand.start);
      const newlinePenalty = /\r?\n/.test(sliceBetween) ? 100000 : 0;
      const dist = Math.abs(cand.start - urlTok.start) + newlinePenalty;
      if (dist < bestScore) {
        bestScore = dist;
        chosenEmail = cand.value;
        bestTokenIdx = j;
      }
    }

    if (bestTokenIdx !== -1) usedEmailIdx.add(bestTokenIdx);
    entries.push({
      url: urlTok.value,
      email: chosenEmail,
      firstName: "",
      lastName: "",
      company: "",
    });
  }

  return entries;
}

function renderManualPreview() {
  state.manualEntries = parseParagraphInputs(el.manualParagraphInput.value);
  const count = state.manualEntries.length;
  el.urlCountHint.textContent =
    count === 1 ? "1 profile URL ready" : `${count} profile URLs ready`;
  el.clearManualBtn.classList.toggle("hidden", !el.manualParagraphInput.value.trim());
  el.manualPreviewWrap.classList.toggle("hidden", count === 0);
  el.manualPreviewTbody.replaceChildren();

  const limit = Math.min(count, 25);
  for (let i = 0; i < limit; i += 1) {
    const entry = state.manualEntries[i];
    const tr = document.createElement("tr");
    tr.append(
      createTextCell(String(i + 1), "num"),
      createTextCell(entry.email || "—"),
      createTextCell(entry.url)
    );
    el.manualPreviewTbody.appendChild(tr);
  }
  if (count > limit) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 3;
    td.className = "muted";
    td.textContent = `…and ${count - limit} more profile(s) detected.`;
    tr.appendChild(td);
    el.manualPreviewTbody.appendChild(tr);
  }
  updateStepper();
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error("Could not read selected file."));
    reader.readAsDataURL(file);
  });
}

function renderUploadPreview() {
  const hasRows = state.uploadedRows.length > 0;
  el.clearUploadBtn.classList.toggle("hidden", !hasRows);
  el.uploadSummary.classList.toggle("hidden", !hasRows);
  el.uploadPreviewWrap.classList.toggle("hidden", !hasRows);
  if (!hasRows) {
    el.uploadPreviewTbody.replaceChildren();
    return;
  }

  el.uploadSummaryText.textContent = `${state.uploadedFileName}: ${state.uploadedRows.length} profile${state.uploadedRows.length === 1 ? "" : "s"} ready`;
  el.uploadPreviewTbody.replaceChildren();

  const previewLimit = Math.min(state.uploadedRows.length, 25);
  for (let i = 0; i < previewLimit; i += 1) {
    const r = state.uploadedRows[i];
    const tr = document.createElement("tr");
    const name = [r.firstName, r.lastName].filter(Boolean).join(" ") || "—";
    tr.append(
      createTextCell(String(i + 1), "num"),
      createTextCell(r.email || "—"),
      createTextCell(name),
      createTextCell(r.company || "—"),
      createTextCell(r.url)
    );
    el.uploadPreviewTbody.appendChild(tr);
  }
  if (state.uploadedRows.length > previewLimit) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 5;
    td.className = "muted";
    td.textContent = `…and ${state.uploadedRows.length - previewLimit} more rows imported.`;
    tr.appendChild(td);
    el.uploadPreviewTbody.appendChild(tr);
  }
}

async function handleSheetFile(file) {
  if (!file) return;
  clearError();

  const lower = file.name.toLowerCase();
  if (!lower.endsWith(".xlsx") && !lower.endsWith(".csv")) {
    showError("Please upload an .xlsx or .csv file.");
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    showError("File exceeds the 2 MB maximum size.");
    return;
  }

  try {
    const contentBase64 = await fileToBase64(file);
    const res = await apiFetch("/api/parse-upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: file.name,
        content_base64: contentBase64,
      }),
    });
    const data = await res.json();
    if (res.status === 401) {
      applyAuthGate(null);
      return;
    }
    if (!res.ok) {
      throw new Error(data.detail || "Could not parse uploaded file.");
    }

    state.uploadedRows = data.rows || [];
    state.uploadedFileName = file.name;
    el.uploadSkippedText.textContent =
      data.skipped_count > 0 ? `${data.skipped_count} row(s) skipped (missing URL)` : "";
    renderUploadPreview();
    updateStepper();
    showToast(`Imported ${state.uploadedRows.length} profile(s)`);
  } catch (err) {
    showError(err.message);
  }
}

/* ============================================================
   Stepper & Extraction Flow
   ============================================================ */
function updateStepper() {
  const inputCount =
    state.inputMode === "upload" ? state.uploadedRows.length : state.manualEntries.length;
  const hasResults = Boolean(state.lastResult?.profiles?.length);

  let activeIndex = 0;
  if (inputCount > 0) activeIndex = 1;
  if (state.isAnalyzing) activeIndex = 1;
  if (hasResults && !state.isAnalyzing) activeIndex = 3;

  el.steps.forEach((stepEl, idx) => {
    if (!stepEl) return;
    const isDone = idx < activeIndex || (hasResults && !state.isAnalyzing && idx <= 3);
    stepEl.classList.toggle("is-done", isDone);
    stepEl.classList.toggle("is-active", !isDone && idx === activeIndex);
  });
}

function setLoading(loading, label = "Extracting…") {
  state.isAnalyzing = loading;
  el.analyzeBtn.disabled = loading;
  el.analyzeSpinner.classList.toggle("hidden", !loading);
  el.analyzeBtnText.textContent = loading ? label : "Extract profiles";
  updateStepper();
}

function buildInputPayload() {
  const rows =
    state.inputMode === "upload" ? state.uploadedRows : state.manualEntries;
  const urls = rows.map((r) => r.url);
  const inputMeta = {};
  for (const r of rows) {
    inputMeta[r.url] = {
      email: r.email || "",
      firstName: r.firstName || "",
      lastName: r.lastName || "",
      company: r.company || "",
    };
  }
  return { urls, inputMeta };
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
    cached_profiles_count:
      typeof pollData.cached_profiles_count === "number"
        ? pollData.cached_profiles_count
        : startData.cached_profiles_count,
  };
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
    valDiv.className = "detail-val selectable-data";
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
    nameTd.className = "selectable-data";
    const nameStrong = document.createElement("strong");
    nameStrong.textContent = rowObj["Full Name"] || profile.slug || "Unknown";
    nameTd.append(
      nameStrong,
      document.createElement("br"),
      createExternalLink(safeProfileUrl, "LinkedIn URL")
    );

    const statusTd = document.createElement("td");
    statusTd.className = "selectable-data";
    const badge = document.createElement("span");
    const matched = /matches|success/i.test(rowObj["Scrap Status"]);
    badge.className = matched ? "badge badge-cache" : "badge badge-warn";
    badge.textContent = rowObj["Scrap Status"];
    statusTd.appendChild(badge);

    const actionTd = document.createElement("td");
    actionTd.className = "no-select";
    const inspectBtn = document.createElement("button");
    inspectBtn.type = "button";
    inspectBtn.className = "btn btn-ghost btn-sm inspect-btn";
    inspectBtn.textContent = "View all";
    inspectBtn.addEventListener("click", () => {
      openDetailModal(rowObj["Full Name"] || profile.normalized_url, rowObj, profile.data);
    });
    actionTd.appendChild(inspectBtn);

    tr.append(
      createTextCell(rowObj["S.no"], "num", true),
      nameTd,
      createTextCell(rowObj["Email"] || "—", "", true),
      createTextCell(rowObj["Designation"] || "—", "", true),
      createTextCell(rowObj["Current Company"] || "—", "", true),
      createTextCell(rowObj["Employees"] || "—", "tabular", true),
      createTextCell(rowObj["Experience"] || "---", "", true),
      createTextCell(rowObj["Employment Type"] || "—", "", true),
      createTextCell(rowObj["Industry"] || "—", "", true),
      createTextCell(rowObj["Location"] || "—", "", true),
      createTextCell(rowObj["Experience Location"] || "—", "", true),
      createTextCell(rowObj["Present Experience"] || "—", "", true),
      statusTd,
      createTextCell(rowObj["Scrapped At"] || "—", "tabular", true),
      actionTd
    );
    el.resultsTbody.appendChild(tr);
  });

  if (typeof result.cached_profiles_count === "number") {
    el.cacheCountPill.textContent = `Saved: ${result.cached_profiles_count}`;
  }
  updateStepper();
}

async function runSingleBatch(batchUrls, inputMeta, batchLabel) {
  setLoading(true, `${batchLabel}Checking cache…`);

  const startRes = await apiFetch("/api/analyze-start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      urls: batchUrls,
      input_metadata: inputMeta,
      bypass_cache: el.bypassCache.checked,
      scrape_company: Boolean(el.scrapeCompany?.checked ?? true),
    }),
  });

  const startData = await startRes.json();
  if (startRes.status === 401) {
    applyAuthGate(null);
    return { abortedAuth: true };
  }
  if (!startRes.ok) {
    if (startRes.status === 429) {
      await fetchHealthQuietly();
    }
    throw new Error(startData.detail || "Failed to start extraction.");
  }

  updateQuotaUI(startData);

  if (!startData.run_id) {
    return mergeOrderedResults(startData, {
      scraped_profiles: [],
      flattened_scraped_profiles: [],
      missing_urls: [],
    });
  }

  const startedAt = Date.now();
  while (true) {
    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    setLoading(true, `${batchLabel}Extracting (${elapsedSec}s)…`);

    if (Date.now() - startedAt > MAX_POLL_WAIT_MS) {
      throw new Error("Timed out waiting for extraction to complete.");
    }

    await sleep(POLL_INTERVAL_MS);

    const statusRes = await apiFetch("/api/analyze-status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        run_id: startData.run_id,
        uncached_urls: startData.uncached_urls,
        input_metadata: inputMeta,
      }),
    });

    const pollData = await statusRes.json();
    if (statusRes.status === 401) {
      applyAuthGate(null);
      return { abortedAuth: true };
    }
    if (!statusRes.ok) {
      throw new Error(pollData.detail || "Failed while checking extraction status.");
    }

    if (pollData.status === "SUCCEEDED") {
      updateQuotaUI(pollData);
      return mergeOrderedResults(startData, pollData);
    }
  }
}

async function handleAnalyze(event) {
  event.preventDefault();
  clearError();

  const { urls, inputMeta } = buildInputPayload();
  if (urls.length === 0) {
    showError(
      state.inputMode === "upload"
        ? "Upload an .xlsx or .csv file containing LinkedIn profile URLs."
        : "Paste at least one LinkedIn profile URL.",
      state.inputMode === "upload" ? el.uploadDropzone : el.manualParagraphInput
    );
    return;
  }

  state.inputMetaByUrl = inputMeta;
  const batchSize = Math.max(1, Math.min(Number(state.health?.max_urls_per_run) || 25, 50));
  const chunks = [];
  for (let i = 0; i < urls.length; i += batchSize) {
    chunks.push(urls.slice(i, i + batchSize));
  }

  setLoading(true, "Checking cache…");

  const skeletonTimer = setTimeout(() => {
    if (state.isAnalyzing) el.skeletonLoader.classList.remove("hidden");
  }, 320);

  const combined = {
    profiles: [],
    flattened_profiles: [],
    cached_count: 0,
    scraped_count: 0,
    missing_urls: [],
    cached_profiles_count: state.health?.cached_profiles_count,
  };

  try {
    for (let i = 0; i < chunks.length; i += 1) {
      const label = chunks.length > 1 ? `Batch ${i + 1}/${chunks.length} · ` : "";
      const batchResult = await runSingleBatch(chunks[i], inputMeta, label);
      if (batchResult?.abortedAuth) return;

      combined.profiles.push(...(batchResult.profiles || []));
      combined.flattened_profiles.push(...(batchResult.flattened_profiles || []));
      combined.cached_count += batchResult.cached_count || 0;
      combined.scraped_count += batchResult.scraped_count || 0;
      combined.missing_urls.push(...(batchResult.missing_urls || []));
      if (typeof batchResult.cached_profiles_count === "number") {
        combined.cached_profiles_count = batchResult.cached_profiles_count;
      }

      if (combined.profiles.length > 0) {
        renderResults(combined);
      }
    }

    showToast(
      combined.scraped_count > 0
        ? `Extracted ${combined.profiles.length} profile(s)`
        : "Loaded from cache"
    );
  } catch (err) {
    if (combined.profiles.length > 0) {
      renderResults(combined);
      showError(`${err.message} (${combined.profiles.length} completed profile(s) kept below.)`);
    } else {
      showError(err.message);
    }
  } finally {
    clearTimeout(skeletonTimer);
    el.skeletonLoader.classList.add("hidden");
    setLoading(false);
  }
}

async function fetchHealthQuietly() {
  try {
    const res = await apiFetch("/api/health", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      updateQuotaUI(data);
    }
  } catch {
    // ignore
  }
}

/* ============================================================
   Exports & History
   ============================================================ */
function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

async function handleExportSaved(format = "csv") {
  clearError();
  const res = await apiFetch(`/api/cache?format=${encodeURIComponent(format)}`);
  if (res.status === 401) {
    applyAuthGate(null);
    return;
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    showError(data.detail || `Failed to export saved ${format.toUpperCase()}.`);
    return;
  }
  const blob = await res.blob();
  triggerBlobDownload(
    blob,
    format === "xlsx" ? "linkedin_cached_profiles.xlsx" : "linkedin_cached_profiles.csv"
  );
  showToast(format === "xlsx" ? "Saved Excel exported" : "Saved CSV exported");
}

async function handleDownloadExport(format = "csv") {
  clearError();
  if (!state.lastResult || !state.lastResult.profiles.length) {
    showToast("Extract profiles first before exporting.");
    return;
  }
  const urls = state.lastResult.profiles
    .map((p) => p?.normalized_url)
    .filter(Boolean);
  const payload =
    urls.length > 0
      ? { format, urls, input_metadata: state.inputMetaByUrl }
      : { format, profiles: state.lastResult.profiles, input_metadata: state.inputMetaByUrl };

  const res = await apiFetch("/api/export-csv", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (res.status === 401) {
    applyAuthGate(null);
    return;
  }
  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    showError(errJson.detail || `Failed to generate ${format.toUpperCase()} file.`);
    return;
  }
  const blob = await res.blob();
  triggerBlobDownload(
    blob,
    format === "xlsx" ? "linkedin_profiles.xlsx" : "linkedin_profiles.csv"
  );
  showToast(format === "xlsx" ? "Excel (.xlsx) downloaded" : "CSV downloaded");
}

function handleDownloadJson() {
  if (!state.lastResult || !state.lastResult.profiles.length) return;
  const rawList = state.lastResult.profiles.map((p) => p.data);
  const blob = new Blob([JSON.stringify(rawList, null, 2)], { type: "application/json" });
  triggerBlobDownload(blob, "linkedin_profiles.json");
  showToast("JSON downloaded");
}

async function loadCacheTable() {
  const res = await apiFetch("/api/cache");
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
    urlTd.className = "selectable-data";
    urlTd.appendChild(createExternalLink(safeUrl, safeUrl));

    const actionTd = document.createElement("td");
    actionTd.className = "no-select";
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger btn-sm del-cache-btn";
    delBtn.textContent = "Remove";
    delBtn.addEventListener("click", async () => {
      await apiFetch(`/api/cache?url=${encodeURIComponent(item.normalized_url)}`, { method: "DELETE" });
      showToast("Removed from history");
      await loadCacheTable();
    });
    actionTd.appendChild(delBtn);

    tr.append(
      urlTd,
      createTextCell(flat["Full Name"] || "—", "", true),
      createTextCell(flat["Designation"] || "—", "", true),
      createTextCell(flat["Current Company"] || "—", "", true),
      createTextCell(flat["Scrapped At"] || "—", "tabular", true),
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
    await apiFetch("/api/cache", { method: "DELETE" });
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

/* ============================================================
   Admin-Only API Key Management & Switch Key Modal
   ============================================================ */
function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

async function loadAdminKeys() {
  if (!isAdminUser()) return;
  try {
    const res = await apiFetch("/api/admin-keys", { cache: "no-store" });
    const data = await res.json();
    if (res.status === 401 || res.status === 403) {
      applyAuthGate(null);
      showToast("Admin session required — please sign in again");
      return;
    }
    if (!res.ok) {
      showToast(data.detail || "Could not load API keys");
      return;
    }
    state.adminKeys = data.keys || [];
    el.adminStatTotal.textContent = String(state.adminKeys.length);
    el.adminStatActive.textContent = data.active_key_summary?.name || "None";
    el.adminStatMonth.textContent = data.current_month || "—";
    if (!el.newKeyStartDate.value) {
      el.newKeyStartDate.value = data.current_date || todayIsoDate();
    }
    updateQuotaUI({
      active_key_summary: data.active_key_summary || null,
      extraction_limit_reached: Boolean(data.active_key_summary?.limit_reached),
      extraction_unavailable: !data.active_key_summary,
      api_keys_count: state.adminKeys.length,
    });
    renderAdminKeysList();
  } catch {
    showToast("Failed to refresh API keys");
  }
}

function createKeyStatusPill(k) {
  const pill = document.createElement("span");
  if (k.limit_reached) {
    pill.className = "pill pill-danger";
    pill.textContent = "Limit reached";
  } else if (k.near_limit) {
    pill.className = "pill pill-warn";
    pill.textContent = "Near limit";
  } else if (k.is_active) {
    pill.className = "pill pill-ok";
    pill.textContent = "Active";
  } else {
    pill.className = "pill";
    pill.textContent = "Standby";
  }
  return pill;
}

function renderAdminKeysList() {
  el.adminKeysList.replaceChildren();
  const isEmpty = state.adminKeys.length === 0;
  el.adminKeysEmpty.classList.toggle("hidden", !isEmpty);
  if (isEmpty) return;

  for (const k of state.adminKeys) {
    const card = document.createElement("article");
    card.className = k.is_active ? "key-card is-active" : "key-card";

    const top = document.createElement("div");
    top.className = "key-card-top";

    const titleWrap = document.createElement("div");
    titleWrap.className = "key-card-title";
    const nameEl = document.createElement("strong");
    nameEl.textContent = k.name;
    titleWrap.append(nameEl, createKeyStatusPill(k));

    if (k.is_active && k.limit_reached) {
      const activeBadge = document.createElement("span");
      activeBadge.className = "pill pill-dark";
      activeBadge.textContent = "Currently selected";
      titleWrap.appendChild(activeBadge);
    }

    const maskSpan = document.createElement("span");
    maskSpan.className = "key-mono";
    maskSpan.textContent = k.masked_key;

    top.append(titleWrap, maskSpan);

    // Usage bar
    const usageBlock = document.createElement("div");
    usageBlock.className = "key-usage-block";

    const usageRow = document.createElement("div");
    usageRow.className = "key-usage-row tabular";
    const usedText = document.createElement("strong");
    usedText.textContent = `${formatNum(k.total_used)} / ${formatNum(k.monthly_limit)} profiles (${k.percent_used}%)`;
    const remainText = document.createElement("span");
    remainText.className = "muted";
    remainText.textContent = `Remaining: ${formatNum(k.remaining)} · Added: ${k.usage_start_date} · Month: ${k.usage_month}`;
    usageRow.append(usedText, remainText);

    usageBlock.append(buildProgressBar(k.total_used, k.monthly_limit), usageRow);

    // Actions
    const actions = document.createElement("div");
    actions.className = "head-actions";

    if (!k.is_active) {
      const activateBtn = document.createElement("button");
      activateBtn.type = "button";
      activateBtn.className = "btn btn-primary btn-sm";
      activateBtn.textContent = "Set active";
      activateBtn.addEventListener("click", () => switchToApiKey(k.id));
      actions.appendChild(activateBtn);
    }

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn btn-secondary btn-sm";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => openEditKeyModal(k));
    actions.appendChild(editBtn);

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "btn btn-ghost btn-sm";
    resetBtn.textContent = "Reset counter";
    resetBtn.addEventListener("click", () => resetApiKeyCounter(k));
    actions.appendChild(resetBtn);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger btn-sm";
    delBtn.textContent = "Delete";
    delBtn.disabled = k.is_active && state.adminKeys.length > 1;
    delBtn.addEventListener("click", () => deleteApiKey(k));
    actions.appendChild(delBtn);

    card.append(top, usageBlock, actions);
    el.adminKeysList.appendChild(card);
  }
}

async function handleAddKey(event) {
  event.preventDefault();
  el.addKeyError.classList.add("hidden");

  const payload = {
    name: el.newKeyName.value.trim(),
    api_key: el.newKeySecret.value.trim(),
    usage_start_date: el.newKeyStartDate.value || todayIsoDate(),
    monthly_limit: Number.parseInt(el.newKeyLimit.value || "5000", 10),
    set_active: el.newKeyActive.checked,
  };

  if (!payload.name || !payload.api_key) {
    el.addKeyError.textContent = "Enter both a name tag and an API key.";
    el.addKeyError.classList.remove("hidden");
    shakeElement(el.addKeyForm);
    return;
  }

  el.addKeySubmitBtn.disabled = true;
  try {
    const res = await apiFetch("/api/admin-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (res.status === 401 || res.status === 403) {
      applyAuthGate(null);
      throw new Error("Admin session required — please sign in as Admin.");
    }
    if (!res.ok) throw new Error(data.detail || "Could not save API key.");

    el.addKeyForm.reset();
    el.newKeyStartDate.value = todayIsoDate();
    el.newKeyLimit.value = "5000";
    state.adminKeys = data.keys || [];
    el.adminStatTotal.textContent = String(state.adminKeys.length);
    el.adminStatActive.textContent = data.active_key_summary?.name || "None";
    updateQuotaUI({
      active_key_summary: data.active_key_summary || null,
      extraction_limit_reached: Boolean(data.active_key_summary?.limit_reached),
      extraction_unavailable: !data.active_key_summary,
    });
    renderAdminKeysList();
    showToast(`Saved API key "${data.key.name}"`);
  } catch (err) {
    el.addKeyError.textContent = err.message;
    el.addKeyError.classList.remove("hidden");
  } finally {
    el.addKeySubmitBtn.disabled = false;
  }
}

async function switchToApiKey(id) {
  const res = await apiFetch("/api/admin-keys", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, set_active: true }),
  });
  const data = await res.json();
  if (res.status === 401 || res.status === 403) {
    applyAuthGate(null);
    return;
  }
  if (!res.ok) {
    showToast(data.detail || "Could not switch key");
    return;
  }
  state.adminKeys = data.keys || [];
  el.adminStatActive.textContent = data.active_key_summary?.name || "None";
  updateQuotaUI({
    active_key_summary: data.active_key_summary || null,
    extraction_limit_reached: Boolean(data.active_key_summary?.limit_reached),
    extraction_unavailable: !data.active_key_summary,
  });
  renderAdminKeysList();
  closeSwitchKeyModal();
  showToast(`Switched active key to "${data.active_key_summary?.name || "key"}"`);
}

async function resetApiKeyCounter(k) {
  const res = await apiFetch("/api/admin-keys", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: k.id, reset_usage: true }),
  });
  const data = await res.json();
  if (!res.ok) {
    showToast(data.detail || "Could not reset counter");
    return;
  }
  state.adminKeys = data.keys || [];
  updateQuotaUI({
    active_key_summary: data.active_key_summary || null,
    extraction_limit_reached: Boolean(data.active_key_summary?.limit_reached),
    extraction_unavailable: !data.active_key_summary,
  });
  renderAdminKeysList();
  showToast(`Counter reset for "${k.name}"`);
}

async function deleteApiKey(k) {
  const res = await apiFetch(`/api/admin-keys?id=${encodeURIComponent(k.id)}`, {
    method: "DELETE",
  });
  const data = await res.json();
  if (!res.ok) {
    showToast(data.detail || "Could not delete key");
    return;
  }
  state.adminKeys = data.keys || [];
  el.adminStatTotal.textContent = String(state.adminKeys.length);
  el.adminStatActive.textContent = data.active_key_summary?.name || "None";
  updateQuotaUI({
    active_key_summary: data.active_key_summary || null,
    extraction_limit_reached: Boolean(data.active_key_summary?.limit_reached),
    extraction_unavailable: !data.active_key_summary,
  });
  renderAdminKeysList();
  showToast(`Deleted "${k.name}"`);
}

async function openSwitchKeyModal() {
  if (!isAdminUser()) return;
  await loadAdminKeys();
  el.switchKeyBody.replaceChildren();

  if (state.adminKeys.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No API keys saved yet. Open API Keys to add your first key.";
    const goBtn = document.createElement("button");
    goBtn.type = "button";
    goBtn.className = "btn btn-primary btn-sm mt-10";
    goBtn.textContent = "Open API Keys";
    goBtn.addEventListener("click", () => {
      closeSwitchKeyModal();
      setView("admin-keys");
    });
    el.switchKeyBody.append(empty, goBtn);
  } else {
    const list = document.createElement("div");
    list.className = "switch-list";
    for (const k of state.adminKeys) {
      const item = document.createElement("div");
      item.className = k.is_active ? "switch-item is-active" : "switch-item";

      const head = document.createElement("div");
      head.className = "switch-item-head";
      const left = document.createElement("div");
      left.className = "key-card-title";
      const title = document.createElement("strong");
      title.textContent = k.name;
      left.append(title, createKeyStatusPill(k));

      const right = document.createElement("div");
      if (k.is_active) {
        const tag = document.createElement("span");
        tag.className = "pill pill-dark";
        tag.textContent = "Selected";
        right.appendChild(tag);
      } else {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-primary btn-sm";
        btn.textContent = "Use this key";
        btn.addEventListener("click", () => switchToApiKey(k.id));
        right.appendChild(btn);
      }
      head.append(left, right);

      const meta = document.createElement("div");
      meta.className = "muted tabular";
      meta.textContent = `${k.masked_key} · ${formatNum(k.total_used)} / ${formatNum(k.monthly_limit)} (${k.percent_used}%)`;

      item.append(head, buildProgressBar(k.total_used, k.monthly_limit), meta);
      list.appendChild(item);
    }
    el.switchKeyBody.appendChild(list);
  }

  el.switchKeyModal.removeAttribute("inert");
  el.switchKeyModal.classList.add("is-open");
  el.closeSwitchModalBtn.focus();
}

function closeSwitchKeyModal() {
  el.switchKeyModal.classList.remove("is-open");
  el.switchKeyModal.setAttribute("inert", "");
}

function openEditKeyModal(k) {
  el.editKeyError.classList.add("hidden");
  el.editKeyId.value = k.id;
  el.editKeyName.value = k.name;
  el.editKeySecret.value = "";
  el.editKeyStartDate.value = k.usage_start_date || todayIsoDate();
  el.editKeyLimit.value = String(k.monthly_limit);
  el.editKeyModal.removeAttribute("inert");
  el.editKeyModal.classList.add("is-open");
  el.editKeyName.focus();
}

function closeEditKeyModal() {
  el.editKeyModal.classList.remove("is-open");
  el.editKeyModal.setAttribute("inert", "");
}

async function handleEditKeySubmit(event) {
  event.preventDefault();
  el.editKeyError.classList.add("hidden");

  const payload = {
    id: el.editKeyId.value,
    name: el.editKeyName.value.trim(),
    usage_start_date: el.editKeyStartDate.value || todayIsoDate(),
    monthly_limit: Number.parseInt(el.editKeyLimit.value || "5000", 10),
  };
  const rotated = el.editKeySecret.value.trim();
  if (rotated) payload.api_key = rotated;

  el.editKeySaveBtn.disabled = true;
  try {
    const res = await apiFetch("/api/admin-keys", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (res.status === 401 || res.status === 403) {
      applyAuthGate(null);
      throw new Error("Admin session required — please sign in as Admin.");
    }
    if (!res.ok) throw new Error(data.detail || "Could not update API key.");

    state.adminKeys = data.keys || [];
    el.adminStatActive.textContent = data.active_key_summary?.name || "None";
    updateQuotaUI({
      active_key_summary: data.active_key_summary || null,
      extraction_limit_reached: Boolean(data.active_key_summary?.limit_reached),
      extraction_unavailable: !data.active_key_summary,
    });
    renderAdminKeysList();
    closeEditKeyModal();
    showToast("API key updated");
  } catch (err) {
    el.editKeyError.textContent = err.message;
    el.editKeyError.classList.remove("hidden");
  } finally {
    el.editKeySaveBtn.disabled = false;
  }
}

/* ============================================================
   Poster Ambient Light & Event Bindings
   ============================================================ */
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

async function loadAdminUsers() {
  if (!isAdminUser()) return;
  try {
    const res = await apiFetch("/api/admin-users", { cache: "no-store" });
    if (res.status === 401 || res.status === 403) {
      applyAuthGate(null);
      return;
    }
    const data = await res.json();
    if (!res.ok) return;
    state.adminUsers = data.users || [];
    renderAdminUsersList();
  } catch {
    // ignore
  }
}

function renderAdminUsersList() {
  el.adminUsersTbody.replaceChildren();
  for (const u of state.adminUsers) {
    const tr = document.createElement("tr");
    const roleTd = document.createElement("td");
    const rolePill = document.createElement("span");
    rolePill.className = u.role === "admin" ? "pill pill-dark" : "pill";
    rolePill.textContent = u.role === "admin" ? "Admin" : "User";
    roleTd.appendChild(rolePill);

    const createdStr = u.created_at ? new Date(u.created_at).toISOString().slice(0, 10) : "—";
    const actionTd = document.createElement("td");
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger btn-sm";
    delBtn.textContent = "Delete";
    delBtn.disabled = u.id === state.user?.id;
    delBtn.addEventListener("click", async () => {
      const res = await apiFetch(`/api/admin-users?id=${encodeURIComponent(u.id)}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.detail || "Could not delete user");
        return;
      }
      state.adminUsers = data.users || [];
      renderAdminUsersList();
      showToast(`Removed ${u.email}`);
    });
    actionTd.appendChild(delBtn);

    tr.append(
      createTextCell(u.email),
      roleTd,
      createTextCell(createdStr, "tabular"),
      actionTd
    );
    el.adminUsersTbody.appendChild(tr);
  }
}

async function handleAddUser(event) {
  event.preventDefault();
  el.addUserError.classList.add("hidden");

  const email = el.newUserEmail.value.trim();
  const password = el.newUserPassword.value;
  const role = el.newUserRole.value === "admin" ? "admin" : "user";
  if (!email || !password) {
    el.addUserError.textContent = "Enter both user email and password.";
    el.addUserError.classList.remove("hidden");
    return;
  }

  el.addUserSubmitBtn.disabled = true;
  try {
    const res = await apiFetch("/api/admin-users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, role }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed to save user.");

    el.addUserForm.reset();
    state.adminUsers = data.users || [];
    renderAdminUsersList();
    showToast(`Saved ${data.user.email} (${data.user.role})`);
  } catch (err) {
    el.addUserError.textContent = err.message;
    el.addUserError.classList.remove("hidden");
  } finally {
    el.addUserSubmitBtn.disabled = false;
  }
}

// Auth & Navigation
el.authForm.addEventListener("submit", handleAuthSubmit);
el.logoutBtn.addEventListener("click", handleLogout);
el.themeToggleBtn.addEventListener("click", toggleTheme);
el.navWorkbenchBtn.addEventListener("click", () => setView("workbench"));
el.navAdminKeysBtn.addEventListener("click", () => setView("admin-keys"));
el.adminBackWorkbenchBtn.addEventListener("click", () => setView("workbench"));
el.wbManageKeysBtn.addEventListener("click", () => setView("admin-keys"));
el.wbSwitchKeyBtn.addEventListener("click", openSwitchKeyModal);
el.bannerSwitchKeyBtn.addEventListener("click", openSwitchKeyModal);

// Input Modes
el.tabManualBtn.addEventListener("click", () => setInputMode("manual"));
el.tabUploadBtn.addEventListener("click", () => setInputMode("upload"));
el.manualParagraphInput.addEventListener("input", renderManualPreview);
el.clearManualBtn.addEventListener("click", () => {
  el.manualParagraphInput.value = "";
  renderManualPreview();
});
el.sampleBtn.addEventListener("click", () => {
  el.manualParagraphInput.value = [
    "katie.olsen@nfiindustries.com — https://www.linkedin.com/in/katiedolaraolsen",
    "Satya Nadella <satya@microsoft.com> https://www.linkedin.com/in/satyanadella/",
  ].join("\n");
  renderManualPreview();
  showToast("Sample loaded");
});

// File Upload & Drag-and-Drop
el.sheetFileInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  handleSheetFile(file);
  e.target.value = "";
});
el.clearUploadBtn.addEventListener("click", () => {
  state.uploadedRows = [];
  state.uploadedFileName = "";
  renderUploadPreview();
  updateStepper();
});
el.uploadDropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  el.uploadDropzone.classList.add("is-dragover");
});
el.uploadDropzone.addEventListener("dragleave", () => {
  el.uploadDropzone.classList.remove("is-dragover");
});
el.uploadDropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  el.uploadDropzone.classList.remove("is-dragover");
  const file = e.dataTransfer?.files?.[0];
  handleSheetFile(file);
});

// Analyze, Export & History
el.analyzeForm.addEventListener("submit", handleAnalyze);
el.downloadCsvBtn.addEventListener("click", () => handleDownloadExport("csv"));
el.downloadXlsxBtn.addEventListener("click", () => handleDownloadExport("xlsx"));
el.downloadJsonBtn.addEventListener("click", handleDownloadJson);
el.loadCacheBtn.addEventListener("click", loadCacheTable);
el.exportAllXlsxBtn.addEventListener("click", () => handleExportSaved("xlsx"));
el.exportAllCacheBtn.addEventListener("click", () => handleExportSaved("csv"));
el.closeCacheBtn.addEventListener("click", () => el.cacheSection.classList.add("hidden"));

// Admin Key Management
el.toggleNewKeyBtn.addEventListener("click", () => {
  const isPass = el.newKeySecret.type === "password";
  el.newKeySecret.type = isPass ? "text" : "password";
  el.toggleNewKeyBtn.textContent = isPass ? "Hide" : "Show";
});
el.addKeyForm.addEventListener("submit", handleAddKey);
el.refreshKeysBtn.addEventListener("click", loadAdminKeys);
el.addUserForm.addEventListener("submit", handleAddUser);
el.refreshUsersBtn.addEventListener("click", loadAdminUsers);
el.editKeyForm.addEventListener("submit", handleEditKeySubmit);

// Modals
el.closeModalBtn.addEventListener("click", closeDetailModal);
el.copyJsonBtn.addEventListener("click", async () => {
  if (!state.activeModalRaw) return;
  await navigator.clipboard.writeText(JSON.stringify(state.activeModalRaw, null, 2));
  showToast("Copied profile JSON");
});
el.detailModal.addEventListener("click", (e) => {
  if (e.target === el.detailModal) closeDetailModal();
});
el.closeSwitchModalBtn.addEventListener("click", closeSwitchKeyModal);
el.switchKeyModal.addEventListener("click", (e) => {
  if (e.target === el.switchKeyModal) closeSwitchKeyModal();
});
el.closeEditModalBtn.addEventListener("click", closeEditKeyModal);
el.editKeyCancelBtn.addEventListener("click", closeEditKeyModal);
el.editKeyModal.addEventListener("click", (e) => {
  if (e.target === el.editKeyModal) closeEditKeyModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (el.detailModal.classList.contains("is-open")) closeDetailModal();
    if (el.switchKeyModal.classList.contains("is-open")) closeSwitchKeyModal();
    if (el.editKeyModal.classList.contains("is-open")) closeEditKeyModal();
  }
});

// Boot
initPosterLight();
initHoldToClear();
renderManualPreview();
fetchHealth();
