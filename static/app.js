const POLL_INTERVAL_MS = 2500;
const MAX_POLL_WAIT_MS = 180000;
const HOLD_CLEAR_MS = 1200;
const THEME_STORAGE_KEY = "scrapeitup_theme";
const TAB_SLOT_KEY = "scrapeitup_tab_slot";
const RING_CIRCUMFERENCE = 2 * Math.PI * 19;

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
  lastJobSourceRows: [],
  comparisonResult: null,
  health: null,
  user: null,
  activeView: "workbench", // "workbench" | "admin-keys"
  inputMode: "manual", // "manual" | "upload"
  manualEntries: [], // [{ url, email, firstName, lastName, company, uploadedFields }]
  uploadedRows: [], // [{ url, email, firstName, lastName, company, uploadedFields }]
  uploadedFileName: "",
  inputMetaByUrl: {},
  adminKeys: [],
  adminUsers: [],
  activeModalRaw: null,
  toastTimer: null,
  isAnalyzing: false,
  jobQueue: [],
  activeJob: null,
  queueWorkerRunning: false,
  queueSeq: 0,
  allowUnload: false,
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

  // Analyze & Progress Ring & Queue
  scrapeCompany: document.getElementById("scrape-company"),
  bypassCache: document.getElementById("bypass-cache"),
  analyzeForm: document.getElementById("analyze-form"),
  analyzeBtn: document.getElementById("analyze-btn"),
  analyzeSpinner: document.getElementById("analyze-spinner"),
  analyzeBtnText: document.getElementById("analyze-btn-text"),
  extractProgressWrap: document.getElementById("extract-progress-wrap"),
  extractProgressCircle: document.getElementById("extract-progress-circle"),
  extractProgressText: document.getElementById("extract-progress-text"),
  queuePanel: document.getElementById("queue-panel"),
  queueCountPill: document.getElementById("queue-count-pill"),
  clearQueueBtn: document.getElementById("clear-queue-btn"),
  queueList: document.getElementById("queue-list"),
  errorBanner: document.getElementById("error-banner"),
  skeletonLoader: document.getElementById("skeleton-loader"),

  // Results & Compare
  resultsSection: document.getElementById("results-section"),
  runSummary: document.getElementById("run-summary"),
  resultsTbody: document.getElementById("results-tbody"),
  resultsComparisonTh: document.getElementById("results-comparison-th"),
  downloadCsvBtn: document.getElementById("download-csv-btn"),
  compareBtn: document.getElementById("compare-btn"),
  compareStatusText: document.getElementById("compare-status-text"),

  // Exports & History buttons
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

  // Modals & Shield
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

  refreshWarningModal: document.getElementById("refresh-warning-modal"),
  refreshStayXBtn: document.getElementById("refresh-stay-x-btn"),
  refreshConfirmBtn: document.getElementById("refresh-confirm-btn"),
  refreshCancelBtn: document.getElementById("refresh-cancel-btn"),

  inspectShield: document.getElementById("inspect-shield"),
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
   Progress Ring & Queue Rendering
   ============================================================ */
function updateExtractProgress(pct, visible = true) {
  if (!el.extractProgressWrap || !el.extractProgressCircle || !el.extractProgressText) return;
  if (!visible) {
    el.extractProgressWrap.classList.add("hidden");
    el.extractProgressWrap.classList.remove("is-complete");
    return;
  }
  const safe = Math.min(100, Math.max(0, Math.round(Number(pct) || 0)));
  const offset = RING_CIRCUMFERENCE * (1 - safe / 100);
  el.extractProgressWrap.classList.remove("hidden");
  el.extractProgressWrap.classList.toggle("is-complete", safe >= 100);
  el.extractProgressCircle.style.strokeDashoffset = offset.toFixed(2);
  el.extractProgressText.textContent = `${safe}%`;
}

function renderQueuePanel() {
  if (!el.queuePanel || !el.queueList) return;
  const queuedCount = state.jobQueue.length;
  const hasAny = Boolean(state.activeJob) || queuedCount > 0;

  el.queuePanel.classList.toggle("hidden", !hasAny);
  el.clearQueueBtn.classList.toggle("hidden", queuedCount === 0);
  el.queueCountPill.textContent = `${queuedCount} queued`;
  el.queueList.replaceChildren();
  if (!hasAny) return;

  if (state.activeJob) {
    const row = document.createElement("div");
    row.className = "queue-item is-running";
    const meta = document.createElement("div");
    meta.className = "queue-item-meta";
    const badge = document.createElement("span");
    badge.className = "pill pill-accent";
    badge.textContent = "Running";
    const label = document.createElement("strong");
    label.textContent = state.activeJob.label;
    const count = document.createElement("span");
    count.className = "muted tabular";
    count.textContent = `${state.activeJob.urls.length} profile(s) · ${Math.round(state.activeJob.progress || 0)}%`;
    meta.append(badge, label, count);
    row.appendChild(meta);
    el.queueList.appendChild(row);
  }

  state.jobQueue.forEach((job, idx) => {
    const row = document.createElement("div");
    row.className = "queue-item";
    const meta = document.createElement("div");
    meta.className = "queue-item-meta";
    const badge = document.createElement("span");
    badge.className = "pill";
    badge.textContent = `Queued #${idx + 1}`;
    const label = document.createElement("strong");
    label.textContent = job.label;
    const count = document.createElement("span");
    count.className = "muted tabular";
    count.textContent = `${job.urls.length} profile(s)`;
    meta.append(badge, label, count);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn btn-ghost btn-sm";
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", () => {
      state.jobQueue = state.jobQueue.filter((q) => q.id !== job.id);
      renderQueuePanel();
      showToast(`Removed "${job.label}" from queue`);
    });

    row.append(meta, removeBtn);
    el.queueList.appendChild(row);
  });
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

  el.navAdminKeysBtn.classList.toggle("hidden", !admin);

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

  el.limitWarningBanner.classList.remove("is-near");
  el.bannerSwitchKeyBtn.classList.add("hidden");

  if (limitReached) {
    el.limitWarningBanner.classList.remove("hidden");
    if (admin && activeKey) {
      el.limitBannerTitle.textContent = `Monthly limit reached for "${activeKey.name}"`;
      el.limitBannerText.textContent = `${formatNum(activeKey.total_used)} / ${formatNum(activeKey.monthly_limit)} profiles used. Switch to another API key immediately to avoid penalties.`;
      el.bannerSwitchKeyBtn.classList.remove("hidden");
    } else {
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
  if (!el.themeToggleBtn) return;
  el.themeToggleBtn.classList.toggle("hidden", !signedIn);
  if (!signedIn) {
    document.documentElement.removeAttribute("data-theme");
    return;
  }
  const saved = localStorage.getItem(THEME_STORAGE_KEY) === "dark" ? "dark" : "light";
  if (saved === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
    el.themeToggleBtn.textContent = "☀️";
    el.themeToggleBtn.setAttribute("aria-label", "Switch to light theme");
    el.themeToggleBtn.setAttribute("aria-pressed", "true");
    el.themeToggleBtn.title = "Switch to light theme";
  } else {
    document.documentElement.removeAttribute("data-theme");
    el.themeToggleBtn.textContent = "🌙";
    el.themeToggleBtn.setAttribute("aria-label", "Switch to dark theme");
    el.themeToggleBtn.setAttribute("aria-pressed", "false");
    el.themeToggleBtn.title = "Switch to dark theme";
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
    state.lastJobSourceRows = [];
    state.comparisonResult = null;
    state.jobQueue = [];
    state.activeJob = null;
    state.adminKeys = [];
    state.adminUsers = [];
    updateExtractProgress(0, false);
    renderQueuePanel();
  }
}

async function fetchHealth() {
  try {
    // Refresh always signs out the current user/admin cleanly
    const navEntries = performance.getEntriesByType?.("navigation");
    const navType = Array.isArray(navEntries) && navEntries[0] ? navEntries[0].type : "";
    if (navType === "reload") {
      await apiFetch("/api/auth?action=logout", { method: "POST" }).catch(() => {});
      setTabSlot("signed_out");
      applyAuthGate(null);
      return;
    }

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
  state.allowUnload = true;
  await apiFetch("/api/auth?action=logout", { method: "POST" }).catch(() => {});
  setTabSlot("signed_out");
  el.authEmail.value = "";
  el.authPassword.value = "";
  state.inputMetaByUrl = {};
  state.uploadedRows = [];
  state.uploadedFileName = "";
  applyAuthGate(null);
  state.allowUnload = false;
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
      uploadedFields: chosenEmail ? { email: chosenEmail } : {},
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
  if (file.size > 4_200_000) {
    showError("File exceeds Netlify's 4.2 MB request payload limit.");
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
   Stepper & Extraction Flow with Queue + Progress Ring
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
  // Keep #analyzeBtn enabled so users can upload/paste next batch and queue it seamlessly!
  el.analyzeBtn.disabled = false;
  el.analyzeSpinner.classList.toggle("hidden", !loading);
  el.analyzeBtnText.textContent = loading ? "Add next to queue" : "Extract profiles";
  if (loading && state.activeJob) {
    el.analyzeBtn.title = label;
  } else {
    el.analyzeBtn.title = "";
  }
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
  const label =
    state.inputMode === "upload"
      ? state.uploadedFileName || `Uploaded sheet (${urls.length})`
      : `Manual input (${urls.length})`;
  return { urls, inputMeta, rows, label };
}

function mergeOrderedResults(startData, pollData) {
  const byUrl = new Map();
  const flatByUrl = new Map();
  const rawByUrl = new Map();

  (startData.cached_profiles || []).forEach((p, i) => {
    byUrl.set(p.normalized_url, p);
    flatByUrl.set(p.normalized_url, (startData.flattened_cached_profiles || [])[i] || {});
    rawByUrl.set(p.normalized_url, (startData.raw_scraped_cached || [])[i] || null);
  });
  (pollData.scraped_profiles || []).forEach((p, i) => {
    byUrl.set(p.normalized_url, p);
    flatByUrl.set(p.normalized_url, (pollData.flattened_scraped_profiles || [])[i] || {});
    rawByUrl.set(p.normalized_url, (pollData.raw_scraped_scraped || [])[i] || null);
  });

  const profiles = [];
  const flattened_profiles = [];
  const raw_scraped_profiles = [];
  for (const normUrl of startData.ordered_urls || []) {
    if (byUrl.has(normUrl)) {
      profiles.push(byUrl.get(normUrl));
      flattened_profiles.push(flatByUrl.get(normUrl));
      raw_scraped_profiles.push(rawByUrl.get(normUrl));
    }
  }

  return {
    profiles,
    flattened_profiles,
    raw_scraped_profiles,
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

  const showComparisonCol = Boolean(state.comparisonResult?.hasMismatches);
  if (el.resultsComparisonTh) {
    el.resultsComparisonTh.classList.toggle("hidden", !showComparisonCol);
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

    const urlTd = document.createElement("td");
    urlTd.className = "selectable-data";
    urlTd.appendChild(createExternalLink(safeProfileUrl, "LinkedIn URL"));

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
    const modalLabel =
      [rowObj["First Name"], rowObj["Last Name"]].filter(Boolean).join(" ") ||
      profile.normalized_url;
    inspectBtn.addEventListener("click", () => {
      openDetailModal(modalLabel, rowObj, profile.data);
    });
    actionTd.appendChild(inspectBtn);

    const cells = [
      createTextCell(rowObj["S.no"], "num", true),
      createTextCell(rowObj["Email"] || "—", "", true),
      createTextCell(rowObj["First Name"] || "—", "", true),
      createTextCell(rowObj["Last Name"] || "—", "", true),
      createTextCell(rowObj["Company"] || "—", "", true),
      urlTd,
      createTextCell(rowObj["Designation"] || "—", "", true),
      createTextCell(rowObj["Current Company"] || "—", "", true),
      createTextCell(rowObj["Employees"] || "—", "tabular", true),
      createTextCell(rowObj["Experience"] || "---", "", true),
      createTextCell(rowObj["Employment Type"] || "—", "", true),
      createTextCell(rowObj["Industry"] || "—", "", true),
      createTextCell(rowObj["Location"] || "—", "", true),
      createTextCell(rowObj["Number of Connections"] || "—", "tabular", true),
      statusTd,
      createTextCell(rowObj["Scrapped At"] || "—", "tabular", true),
      createTextCell(rowObj["Headline"] || "—", "", true),
      createTextCell(rowObj["Experience Location"] || "—", "", true),
      createTextCell(rowObj["Present Experience"] || "—", "", true),
    ];

    if (showComparisonCol) {
      const compVal =
        state.comparisonResult.byUrl[profile.normalized_url] ??
        state.comparisonResult.byUrl[normUrl] ??
        "True";
      rowObj["Comparison Match"] = compVal;
      const compTd = createTextCell(compVal, "", true);
      if (compVal.startsWith("False")) {
        compTd.classList.add("status-err");
      } else {
        compTd.classList.add("status-ok");
      }
      cells.push(compTd);
    }

    cells.push(actionTd);
    tr.append(...cells);
    el.resultsTbody.appendChild(tr);
  });

  if (typeof result.cached_profiles_count === "number") {
    el.cacheCountPill.textContent = `Saved: ${result.cached_profiles_count}`;
  }
  updateStepper();
}

async function runSingleBatch(batchUrls, inputMeta, onProgress) {
  onProgress?.(8);

  const startRes = await apiFetch("/api/analyze-start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      urls: batchUrls,
      input_metadata: inputMeta,
      bypass_cache: state.activeJob?.bypassCache ?? el.bypassCache.checked,
      scrape_company: state.activeJob?.scrapeCompany ?? Boolean(el.scrapeCompany?.checked ?? true),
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
    onProgress?.(100);
    return mergeOrderedResults(startData, {
      scraped_profiles: [],
      flattened_scraped_profiles: [],
      raw_scraped_scraped: [],
      missing_urls: [],
    });
  }

  onProgress?.(22);
  const startedAt = Date.now();
  let pollTicks = 0;

  while (true) {
    if (Date.now() - startedAt > MAX_POLL_WAIT_MS) {
      throw new Error("Timed out waiting for extraction to complete.");
    }

    await sleep(POLL_INTERVAL_MS);
    pollTicks += 1;
    const simulated = Math.min(92, 24 + Math.round((1 - Math.exp(-pollTicks / 5)) * 68));
    onProgress?.(simulated);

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
      onProgress?.(100);
      updateQuotaUI(pollData);
      return mergeOrderedResults(startData, pollData);
    }
  }
}

async function executeQueuedJob(job) {
  state.activeJob = job;
  job.status = "running";
  job.progress = 3;
  state.comparisonResult = null;
  if (el.compareStatusText) {
    el.compareStatusText.textContent = "";
    el.compareStatusText.className = "compare-status hidden";
  }

  renderQueuePanel();
  updateExtractProgress(3, true);
  setLoading(true, `Running ${job.label}…`);

  state.inputMetaByUrl = job.inputMeta;
  state.lastJobSourceRows = job.sourceRows;

  const batchSize = Math.max(1, Math.min(Number(state.health?.max_urls_per_run) || 25, 50));
  const chunks = [];
  for (let i = 0; i < job.urls.length; i += batchSize) {
    chunks.push(job.urls.slice(i, i + batchSize));
  }

  const skeletonTimer = setTimeout(() => {
    if (state.isAnalyzing) el.skeletonLoader.classList.remove("hidden");
  }, 320);

  const combined = {
    profiles: [],
    flattened_profiles: [],
    raw_scraped_profiles: [],
    cached_count: 0,
    scraped_count: 0,
    missing_urls: [],
    cached_profiles_count: state.health?.cached_profiles_count,
  };

  try {
    for (let i = 0; i < chunks.length; i += 1) {
      const batchResult = await runSingleBatch(chunks[i], job.inputMeta, (chunkPct) => {
        const overall = Math.round(((i + chunkPct / 100) / chunks.length) * 100);
        job.progress = overall;
        updateExtractProgress(overall, true);
        renderQueuePanel();
      });

      if (batchResult?.abortedAuth) return;

      combined.profiles.push(...(batchResult.profiles || []));
      combined.flattened_profiles.push(...(batchResult.flattened_profiles || []));
      combined.raw_scraped_profiles.push(...(batchResult.raw_scraped_profiles || []));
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

    job.progress = 100;
    updateExtractProgress(100, true);

    if (combined.profiles.length > 0) {
      // Auto-download CSV upon completion for each finished batch
      await handleDownloadExport("csv", { isAuto: true });
      showToast(
        combined.scraped_count > 0
          ? `Extracted ${combined.profiles.length} profile(s) · CSV auto-downloaded`
          : `Loaded ${combined.profiles.length} cached profile(s) · CSV auto-downloaded`
      );
    }
  } catch (err) {
    if (combined.profiles.length > 0) {
      renderResults(combined);
      await handleDownloadExport("csv", { isAuto: true });
      showError(`${err.message} (${combined.profiles.length} completed profile(s) kept below.)`);
    } else {
      showError(err.message);
    }
  } finally {
    clearTimeout(skeletonTimer);
    el.skeletonLoader.classList.add("hidden");
    state.activeJob = null;
    renderQueuePanel();
  }
}

async function processQueueWorker() {
  if (state.queueWorkerRunning) return;
  state.queueWorkerRunning = true;
  try {
    while (state.jobQueue.length > 0 && state.user) {
      const nextJob = state.jobQueue.shift();
      await executeQueuedJob(nextJob);
    }
  } finally {
    state.queueWorkerRunning = false;
    state.activeJob = null;
    setLoading(false);
    renderQueuePanel();
  }
}

function handleAnalyze(event) {
  event.preventDefault();
  clearError();

  const { urls, inputMeta, rows, label } = buildInputPayload();
  if (urls.length === 0) {
    showError(
      state.inputMode === "upload"
        ? "Upload an .xlsx or .csv file containing LinkedIn profile URLs."
        : "Paste at least one LinkedIn profile URL.",
      state.inputMode === "upload" ? el.uploadDropzone : el.manualParagraphInput
    );
    return;
  }

  const wasBusy = state.queueWorkerRunning || Boolean(state.activeJob);
  state.jobQueue.push({
    id: ++state.queueSeq,
    label,
    urls,
    inputMeta,
    sourceRows: rows.map((r) => ({ ...r, uploadedFields: { ...(r.uploadedFields || {}) } })),
    scrapeCompany: Boolean(el.scrapeCompany?.checked ?? true),
    bypassCache: Boolean(el.bypassCache?.checked),
    status: "queued",
    progress: 0,
  });

  // Clear current input draft so the user can immediately queue another file or batch
  if (state.inputMode === "upload") {
    state.uploadedRows = [];
    state.uploadedFileName = "";
    el.uploadSkippedText.textContent = "";
    renderUploadPreview();
  } else {
    el.manualParagraphInput.value = "";
    renderManualPreview();
  }

  renderQueuePanel();
  if (wasBusy) {
    showToast(`Queued "${label}" (${state.jobQueue.length} waiting)`);
  }
  processQueueWorker();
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
   Compare Feature (Uploaded vs Extracted Row & Column-Wise)
   ============================================================ */
function normTextCompare(val) {
  return String(val || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normCompanyCompare(val) {
  return String(val || "")
    .toLowerCase()
    .replace(/\b(inc|incorporated|llc|ltd|limited|corp|corporation|pvt|co|company)\b\.?/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function stringsMatchLoose(upVal, extVal, mode = "exact") {
  const a = mode === "company" ? normCompanyCompare(upVal) : normTextCompare(upVal);
  const b = mode === "company" ? normCompanyCompare(extVal) : normTextCompare(extVal);
  if (!a || !b) return true;
  if (a === b) return true;
  if (mode === "company" || mode === "fuzzy") {
    return a.includes(b) || b.includes(a);
  }
  return false;
}

function getClientRawExtracted(profile, flat, serverRaw) {
  if (serverRaw && typeof serverRaw === "object") {
    return serverRaw;
  }
  const src = profile?.data || {};
  let firstName = String(src.first_name || src.firstName || "").trim();
  let lastName = String(src.last_name || src.lastName || "").trim();
  const fullName = String(src.full_name || src.fullName || src.name || "").trim();
  if (fullName && (!firstName || !lastName)) {
    const tokens = fullName.split(/\s+/);
    if (!firstName && tokens[0]) firstName = tokens[0];
    if (!lastName && tokens.length > 1) lastName = tokens.slice(1).join(" ");
  }
  return {
    email: String(src.email || src.workEmail || src.contactEmail || "").trim(),
    firstName,
    lastName,
    fullName: fullName || `${firstName} ${lastName}`.trim(),
    currentCompany: flat["Current Company"] || "",
    designation: flat["Designation"] || "",
    employees: flat["Employees"] || "",
    experience: flat["Experience"] || "",
    employmentType: flat["Employment Type"] || "",
    industry: flat["Industry"] || "",
    location: flat["Location"] || "",
    connections: flat["Number of Connections"] || "",
    headline: flat["Headline"] || "",
    experienceLocation: flat["Experience Location"] || "",
    presentExperience: flat["Present Experience"] || "",
  };
}

async function handleCompare() {
  clearError();
  if (!state.lastResult || !state.lastResult.profiles.length) {
    showToast("Extract profiles first before comparing.");
    return;
  }

  const sourceByUrl = new Map();
  for (const row of state.lastJobSourceRows || []) {
    if (row?.url) sourceByUrl.set(row.url.toLowerCase(), row);
  }

  if (sourceByUrl.size === 0) {
    el.compareStatusText.textContent = "No uploaded input rows available to compare.";
    el.compareStatusText.className = "compare-status";
    el.compareStatusText.classList.remove("hidden");
    return;
  }

  const comparisonByUrl = {};
  let mismatchRowCount = 0;

  state.lastResult.profiles.forEach((profile, idx) => {
    const normUrl = String(profile.normalized_url || "");
    const flat = state.lastResult.flattened_profiles[idx] || {};
    const serverRaw = (state.lastResult.raw_scraped_profiles || [])[idx] || null;
    const ext = getClientRawExtracted(profile, flat, serverRaw);
    const srcRow = sourceByUrl.get(normUrl.toLowerCase()) || state.lastJobSourceRows[idx] || {};
    const up = srcRow.uploadedFields || srcRow;

    const mismatches = [];

    // Name comparison (First Name / Last Name / Full Name)
    let nameMismatch = false;
    if (up.firstName && ext.firstName && !stringsMatchLoose(up.firstName, ext.firstName)) {
      nameMismatch = true;
    }
    if (up.lastName && ext.lastName && !stringsMatchLoose(up.lastName, ext.lastName)) {
      nameMismatch = true;
    }
    if (!up.firstName && !up.lastName && up.fullName && ext.fullName) {
      if (!stringsMatchLoose(up.fullName, ext.fullName)) nameMismatch = true;
    }
    if (nameMismatch) mismatches.push("Mismatched Name");

    // Email (compare only if both uploaded and extracted are non-empty)
    if (up.email && ext.email && !stringsMatchLoose(up.email, ext.email)) {
      mismatches.push("Mismatched Email");
    }

    // Company (uploaded Company/Current Company vs extracted Current Company)
    const upCompany = up.currentCompany || up.company || "";
    if (upCompany && ext.currentCompany && !stringsMatchLoose(upCompany, ext.currentCompany, "company")) {
      mismatches.push("Mismatched Company");
    }

    // Any extra overlapping columns in uploaded CSV/XLSX
    const extraChecks = [
      ["designation", "Designation", "fuzzy"],
      ["employees", "Employees", "exact"],
      ["experience", "Experience", "fuzzy"],
      ["employmentType", "Employment Type", "fuzzy"],
      ["industry", "Industry", "fuzzy"],
      ["location", "Location", "fuzzy"],
      ["connections", "Number of Connections", "exact"],
      ["headline", "Headline", "fuzzy"],
      ["experienceLocation", "Experience Location", "fuzzy"],
      ["presentExperience", "Present Experience", "fuzzy"],
    ];

    for (const [key, label, mode] of extraChecks) {
      const upVal = up[key];
      const extVal = ext[key];
      const trVal = flat[label] && flat[label] !== "---" ? flat[label] : "";
      if (
        upVal &&
        extVal &&
        extVal !== "---" &&
        !stringsMatchLoose(upVal, extVal, mode) &&
        !(trVal && stringsMatchLoose(upVal, trVal, mode))
      ) {
        mismatches.push(`Mismatched ${label}`);
      }
    }

    if (mismatches.length > 0) {
      mismatchRowCount += 1;
      comparisonByUrl[normUrl] = `False (Row ${idx + 1}: ${mismatches.join(", ")})`;
    } else {
      comparisonByUrl[normUrl] = "True";
    }
  });

  if (mismatchRowCount === 0) {
    state.comparisonResult = null;
    renderResults(state.lastResult);
    el.compareStatusText.textContent = "No mismatches found. All uploaded and extracted values match.";
    el.compareStatusText.className = "compare-status is-match";
    showToast("Comparison complete: No mismatches found");
    return;
  }

  state.comparisonResult = {
    hasMismatches: true,
    mismatchCount: mismatchRowCount,
    byUrl: comparisonByUrl,
  };
  renderResults(state.lastResult);

  el.compareStatusText.textContent = `Mismatch found in ${mismatchRowCount} of ${state.lastResult.profiles.length} row(s).`;
  el.compareStatusText.className = "compare-status is-mismatch";

  await handleDownloadExport("csv", {
    isAuto: true,
    comparisonByUrl,
    filename: "compared_extracted_profiles.csv",
  });
  showToast(`Downloaded compared_extracted_profiles.csv (${mismatchRowCount} mismatch${mismatchRowCount === 1 ? "" : "es"})`);
}

/* ============================================================
   Exports & History (CSV Only)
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

async function handleExportSaved() {
  clearError();
  const res = await apiFetch("/api/cache?format=csv");
  if (res.status === 401) {
    applyAuthGate(null);
    return;
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    showError(data.detail || "Failed to export saved CSV.");
    return;
  }
  const blob = await res.blob();
  triggerBlobDownload(blob, "linkedin_cached_profiles.csv");
  showToast("Saved CSV exported");
}

async function handleDownloadExport(format = "csv", options = {}) {
  clearError();
  if (!state.lastResult || !state.lastResult.profiles.length) {
    if (!options.isAuto) showToast("Extract profiles first before exporting.");
    return;
  }
  const urls = state.lastResult.profiles
    .map((p) => p?.normalized_url)
    .filter(Boolean);

  const comparisonMatches = options.comparisonByUrl || null;
  const filename = options.filename || "linkedin_profiles.csv";

  const payload =
    urls.length > 0
      ? {
          format: "csv",
          urls,
          input_metadata: state.inputMetaByUrl,
          ...(comparisonMatches ? { comparison_matches: comparisonMatches, filename } : {}),
        }
      : {
          format: "csv",
          profiles: state.lastResult.profiles,
          input_metadata: state.inputMetaByUrl,
          ...(comparisonMatches ? { comparison_matches: comparisonMatches, filename } : {}),
        };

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
    showError(errJson.detail || "Failed to generate CSV file.");
    return;
  }
  const blob = await res.blob();
  triggerBlobDownload(blob, filename);
  if (!options.isAuto) {
    showToast("CSV downloaded");
  }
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

    const displayName = [flat["First Name"], flat["Last Name"]].filter(Boolean).join(" ") || "—";

    tr.append(
      urlTd,
      createTextCell(displayName, "", true),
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
   Admin User Management
   ============================================================ */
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

/* ============================================================
   Refresh Warning + Auto Sign-Out + Anti-Inspect Hardening
   ============================================================ */
function openRefreshWarningModal() {
  if (!el.refreshWarningModal) return;
  el.refreshWarningModal.removeAttribute("inert");
  el.refreshWarningModal.classList.add("is-open");
  el.refreshCancelBtn?.focus();
}

function closeRefreshWarningModal() {
  if (!el.refreshWarningModal) return;
  el.refreshWarningModal.classList.remove("is-open");
  el.refreshWarningModal.setAttribute("inert", "");
}

function isSelectionAllowedForCopy(target) {
  const node =
    target instanceof Element
      ? target
      : window.getSelection()?.anchorNode?.parentElement || null;
  if (!node) return false;
  return Boolean(node.closest(".selectable-data, input, textarea"));
}

function initRefreshAndSecurityGuards() {
  // Confirm refresh / sign-out on keyboard refresh (F5, Ctrl+R, Cmd+R)
  document.addEventListener("keydown", (e) => {
    const key = String(e.key || "").toUpperCase();
    const isReloadKey =
      e.key === "F5" || ((e.ctrlKey || e.metaKey) && key === "R");
    if (isReloadKey && state.user) {
      e.preventDefault();
      openRefreshWarningModal();
      return;
    }

    // Block DevTools & Save/Source inspection shortcuts
    const blockedCombo =
      e.key === "F12" ||
      ((e.ctrlKey || e.metaKey) && e.shiftKey && ["I", "J", "C", "K"].includes(key)) ||
      ((e.ctrlKey || e.metaKey) && ["U", "S"].includes(key));
    if (blockedCombo) {
      e.preventDefault();
      e.stopPropagation();
    }
  });

  el.refreshCancelBtn?.addEventListener("click", closeRefreshWarningModal);
  el.refreshStayXBtn?.addEventListener("click", closeRefreshWarningModal);
  el.refreshWarningModal?.addEventListener("click", (e) => {
    if (e.target === el.refreshWarningModal) closeRefreshWarningModal();
  });
  el.refreshConfirmBtn?.addEventListener("click", async () => {
    state.allowUnload = true;
    await apiFetch("/api/auth?action=logout", { method: "POST" }).catch(() => {});
    setTabSlot("signed_out");
    window.location.reload();
  });

  // Native beforeunload prompt when user clicks the browser Reload button
  window.addEventListener("beforeunload", (e) => {
    if (state.user && !state.allowUnload) {
      e.preventDefault();
      e.returnValue = "Refreshing will sign you out and your progress will be gone.";
    }
  });

  // When page actually unloads/reloads after user confirms, beacon logout
  window.addEventListener("pagehide", () => {
    if (state.user) {
      setTabSlot("signed_out");
      if (typeof navigator.sendBeacon === "function") {
        navigator.sendBeacon("/api/auth?action=logout");
      }
    }
  });

  // Block right-click Inspect context menu
  document.addEventListener("contextmenu", (e) => {
    e.preventDefault();
  });

  // Allow copying ONLY from scraped cells/modals/form inputs
  document.addEventListener("copy", (e) => {
    if (!isSelectionAllowedForCopy(e.target)) {
      e.preventDefault();
    }
  });
  document.addEventListener("cut", (e) => {
    if (!isSelectionAllowedForCopy(e.target)) {
      e.preventDefault();
    }
  });
  document.addEventListener("dragstart", (e) => {
    e.preventDefault();
  });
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

// Analyze, Queue, Export, Compare & History
el.analyzeForm.addEventListener("submit", handleAnalyze);
el.clearQueueBtn?.addEventListener("click", () => {
  state.jobQueue = [];
  renderQueuePanel();
  showToast("Queued items cleared");
});
el.downloadCsvBtn.addEventListener("click", () => handleDownloadExport("csv"));
el.compareBtn?.addEventListener("click", handleCompare);
el.loadCacheBtn.addEventListener("click", loadCacheTable);
el.exportAllCacheBtn.addEventListener("click", handleExportSaved);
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
    if (el.refreshWarningModal?.classList.contains("is-open")) closeRefreshWarningModal();
  }
});

// Boot
initPosterLight();
initHoldToClear();
initRefreshAndSecurityGuards();
renderManualPreview();
fetchHealth();
