import { formatApiKeyPublic } from "./cache.mjs";
import { decryptSecret } from "./crypto.mjs";
import { HttpError } from "./http.mjs";
import { normalizeLinkedinUrl, normalizeUrlList } from "./url.mjs";

const APIFY_API_BASE = "https://api.apify.com/v2";
const DEFAULT_ACTOR_PATH = "supreme_coder~linkedin-profile-scraper";
const RUN_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const TERMINAL_FAILED_STATUSES = new Set([
  "FAILED",
  "ABORTED",
  "TIMED-OUT",
  "TIMING-OUT",
  "ABORTING",
]);

function extractItemSlug(item) {
  if (!item || typeof item !== "object") return null;

  for (const key of ["inputUrl", "profileUrl", "linkedinUrl", "linkedin_url", "url"]) {
    const val = item[key];
    if (typeof val === "string" && val.trim()) {
      try {
        return normalizeLinkedinUrl(val).slug;
      } catch {
        // continue checking other fields
      }
    }
  }

  for (const key of ["username", "publicIdentifier", "id"]) {
    const val = item[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim().toLowerCase();
    }
  }
  return null;
}

async function readUpstreamErrorDetail(res) {
  try {
    const text = await res.text();
    if (!text) return "";
    try {
      const obj = JSON.parse(text);
      return String(obj?.error?.message || obj?.error || obj?.message || obj?.detail || "").slice(0, 200);
    } catch {
      return text.slice(0, 200);
    }
  } catch {
    return "";
  }
}

function sanitizeRoleError(isAdmin, adminMsg, userMsg, statusCode, extra = {}) {
  const err = new HttpError(statusCode, isAdmin ? adminMsg : userMsg);
  err.meta = extra;
  return err;
}

/**
 * Verify an upstream Apify API key (strictly Admin only).
 */
export async function verifyScraperKey(rawKey, fetchImpl = fetch) {
  const token = String(rawKey || "").trim();
  if (!token || token.length < 12 || token.length > 256 || /\s/.test(token)) {
    throw new HttpError(400, "Enter a valid API key.");
  }

  let res;
  try {
    res = await fetchImpl(`${APIFY_API_BASE}/users/me`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new HttpError(502, "Could not reach Apify API. Check network connectivity.");
  }

  if (res.status === 403) {
    // Scoped tokens may lack users:read; probe actor-runs read instead
    const runsRes = await fetchImpl(`${APIFY_API_BASE}/actor-runs?limit=1`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (runsRes.ok) {
      return { valid: true, username: "scoped-token" };
    }
    throw new HttpError(403, "API key lacks required Apify permissions.");
  }

  if (res.status === 401) {
    throw new HttpError(401, "Apify rejected this API key (unauthorized or expired).");
  }
  if (!res.ok) {
    const detail = await readUpstreamErrorDetail(res);
    throw new HttpError(502, `Apify validation returned HTTP ${res.status}${detail ? `: ${detail}` : ""}`);
  }

  const payload = await res.json();
  return {
    valid: true,
    username: payload?.data?.username || "",
  };
}

/**
 * Build safe quota status returned to clients.
 * Normal users receive ONLY boolean flags — ZERO provider names, key tags, or usage counts.
 */
export async function buildQuotaContext(store, userRole) {
  const isAdmin = userRole === "admin";
  let allKeys = null;
  let activeRow = null;
  try {
    if (isAdmin) {
      allKeys = await store.listApiKeys();
      activeRow = allKeys.find((k) => k.is_active) || null;
    } else {
      activeRow = await store.getActiveApiKey();
    }
  } catch (err) {
    if (err?.code === "PGRST205" || err?.code === "42P01") {
      return {
        extraction_limit_reached: false,
        extraction_unavailable: true,
        ...(isAdmin ? { active_key_summary: null, api_keys_count: 0, has_alternative_keys: false } : {}),
      };
    }
    throw err;
  }

  if (!activeRow) {
    return {
      extraction_limit_reached: false,
      extraction_unavailable: true,
      ...(isAdmin
        ? {
            active_key_summary: null,
            api_keys_count: allKeys.length,
            has_alternative_keys: false,
          }
        : {}),
    };
  }

  const pub = formatApiKeyPublic(activeRow);
  const ctx = {
    extraction_limit_reached: pub.limit_reached,
    extraction_unavailable: false,
  };

  if (isAdmin) {
    ctx.active_key_summary = pub;
    ctx.api_keys_count = allKeys.length;
    ctx.has_alternative_keys = allKeys.length > 1;
  }
  return ctx;
}

/**
 * Step 1 (Netlify-safe async trigger): check cache, enforce monthly key limit, start Apify actor run.
 */
export async function startAnalysis({
  rawUrls,
  userId,
  userRole = "user",
  settings,
  store,
  bypassCache = false,
  scrapeCompany = true,
  fetchImpl = fetch,
}) {
  const isAdmin = userRole === "admin";
  const entries = normalizeUrlList(rawUrls);
  if (entries.length > settings.maxUrlsPerRun) {
    throw new HttpError(400, `Maximum ${settings.maxUrlsPerRun} profiles per extraction batch.`);
  }

  const orderedUrls = entries.map((e) => e.normalizedUrl);
  const cachedProfiles = [];
  const uncachedEntries = [];

  if (!bypassCache) {
    const cacheMap = await store.getCachedProfilesBatch(orderedUrls, settings.cacheTtlDays);
    const cacheHitUrls = [];
    for (const entry of entries) {
      const cached = cacheMap.get(entry.normalizedUrl);
      if (cached) {
        cacheHitUrls.push(entry.normalizedUrl);
        cachedProfiles.push({
          normalized_url: entry.normalizedUrl,
          slug: entry.slug,
          source: "cache",
          fetched_at: cached.fetched_at,
          data: cached.data,
        });
      } else {
        uncachedEntries.push(entry);
      }
    }
    if (cacheHitUrls.length > 0) {
      await store.linkUserProfilesBatch(userId, cacheHitUrls);
    }
  } else {
    uncachedEntries.push(...entries);
  }

  // All requested URLs served from cache — zero upstream calls or quota consumed.
  if (uncachedEntries.length === 0) {
    const quota = await buildQuotaContext(store, userRole);
    return {
      run_id: null,
      status: "SUCCEEDED",
      ordered_urls: orderedUrls,
      cached_profiles: cachedProfiles,
      uncached_urls: [],
      cached_profiles_count: await store.countUserProfiles(userId),
      ...quota,
    };
  }

  const activeKeyRow = await store.getActiveApiKey();
  if (!activeKeyRow) {
    throw sanitizeRoleError(
      isAdmin,
      "No active API key is configured. Add and activate an Apify API key in API Keys.",
      "Extraction service is temporarily unavailable. Please contact your administrator.",
      503
    );
  }

  const keyInfo = formatApiKeyPublic(activeKeyRow);

  if (keyInfo.limit_reached) {
    throw sanitizeRoleError(
      isAdmin,
      `Monthly limit reached for active key "${keyInfo.name}" (${keyInfo.total_used}/${keyInfo.monthly_limit}). Switch to another key to avoid penalties.`,
      "Monthly extraction limit has been reached. Please contact your administrator to continue.",
      429,
      { limit_reached: true }
    );
  }

  if (keyInfo.total_used + uncachedEntries.length > keyInfo.monthly_limit) {
    throw sanitizeRoleError(
      isAdmin,
      `Active key "${keyInfo.name}" has only ${keyInfo.remaining} profile(s) remaining this month (${keyInfo.total_used}/${keyInfo.monthly_limit}), but this batch needs ${uncachedEntries.length}. Reduce batch size or switch to another key.`,
      "This batch exceeds the remaining monthly extraction allowance. Please try fewer URLs or contact your administrator.",
      429,
      { limit_reached: keyInfo.remaining === 0 }
    );
  }

  const apiKey = decryptSecret(activeKeyRow.key_ciphertext, settings);
  const actorPath = (settings.apifyActorId || DEFAULT_ACTOR_PATH).replace("/", "~");
  const chargeCeiling = Number(settings.maxTotalChargeUsd || 0.5);

  let res;
  try {
    res = await fetchImpl(
      `${APIFY_API_BASE}/acts/${encodeURIComponent(actorPath)}/runs?waitForFinish=0&maxTotalChargeUsd=${encodeURIComponent(chargeCeiling)}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          urls: uncachedEntries.map((e) => ({ url: e.normalizedUrl })),
          scrapeCompany: Boolean(scrapeCompany),
          findContacts: false,
        }),
      }
    );
  } catch {
    throw sanitizeRoleError(
      isAdmin,
      "Failed to connect to Apify actor run endpoint.",
      "Extraction service could not be reached. Please try again shortly.",
      502
    );
  }

  if (res.status === 401 || res.status === 403) {
    throw sanitizeRoleError(
      isAdmin,
      `Apify rejected active key "${keyInfo.name}" (HTTP ${res.status}). Check or switch keys in API Keys.`,
      "Extraction service is temporarily unavailable. Please contact your administrator.",
      502
    );
  }

  if (res.status === 402 || res.status === 429) {
    const detail = await readUpstreamErrorDetail(res);
    throw sanitizeRoleError(
      isAdmin,
      `Active key "${keyInfo.name}" hit an Apify quota or usage limit (HTTP ${res.status}${detail ? `: ${detail}` : ""}). Switch keys to avoid penalties.`,
      "Monthly extraction limit has been reached. Please contact your administrator.",
      429,
      { limit_reached: true }
    );
  }

  if (!res.ok) {
    const detail = await readUpstreamErrorDetail(res);
    throw sanitizeRoleError(
      isAdmin,
      `Apify failed to start scrape run (HTTP ${res.status}${detail ? `: ${detail}` : ""}).`,
      "Unable to start extraction right now. Please try again later.",
      502
    );
  }

  let runPayload;
  try {
    runPayload = await res.json();
  } catch {
    throw sanitizeRoleError(
      isAdmin,
      "Apify returned invalid JSON when starting run.",
      "Unable to start extraction right now. Please try again later.",
      502
    );
  }

  const runId = String(runPayload?.data?.id || "").trim();
  if (!runId || !RUN_ID_RE.test(runId)) {
    throw sanitizeRoleError(
      isAdmin,
      "Apify did not return a valid run ID.",
      "Unable to start extraction right now. Please try again later.",
      502
    );
  }

  const uncachedUrls = uncachedEntries.map((e) => e.normalizedUrl);
  await store.createScrapeJob({
    snapshotId: runId,
    userId,
    apiKeyId: activeKeyRow.id,
    uncachedUrls,
  });

  const quota = await buildQuotaContext(store, userRole);
  return {
    run_id: runId,
    status: runPayload?.data?.status || "RUNNING",
    ordered_urls: orderedUrls,
    cached_profiles: cachedProfiles,
    uncached_urls: uncachedUrls,
    cached_profiles_count: await store.countUserProfiles(userId),
    ...quota,
  };
}

/**
 * Step 2 (poll progress): checks Apify run status; when SUCCEEDED, collects dataset items,
 * stores in cache, links to user, and atomically records usage ONCE on the triggering key.
 */
export async function pollAnalysisStatus({
  runId,
  uncachedUrls = [],
  userId,
  userRole = "user",
  settings,
  store,
  fetchImpl = fetch,
}) {
  const isAdmin = userRole === "admin";
  const cleanedRunId = String(runId || "").trim();
  if (!RUN_ID_RE.test(cleanedRunId)) {
    throw new HttpError(400, "Invalid extraction job ID.");
  }

  const job = await store.getScrapeJob(cleanedRunId);
  if (!job) {
    throw new HttpError(404, "Extraction job not found.");
  }
  if (job.user_id !== userId && !isAdmin) {
    throw new HttpError(403, "Forbidden: you cannot access another user's extraction job.");
  }

  // Always poll with the exact key that started the run (even if Admin switched keys mid-run).
  const keyRow =
    (job.api_key_id ? await store.getApiKeyById(job.api_key_id) : null) ||
    (await store.getActiveApiKey());

  if (!keyRow) {
    throw sanitizeRoleError(
      isAdmin,
      "The API key used for this job is no longer available.",
      "Extraction service is temporarily unavailable. Please contact your administrator.",
      503
    );
  }

  const apiKey = decryptSecret(keyRow.key_ciphertext, settings);

  let runRes;
  try {
    runRes = await fetchImpl(
      `${APIFY_API_BASE}/actor-runs/${encodeURIComponent(cleanedRunId)}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}` },
      }
    );
  } catch {
    throw sanitizeRoleError(
      isAdmin,
      "Failed to reach Apify run status endpoint.",
      "Unable to check extraction status right now. Please try again.",
      502
    );
  }

  if (!runRes.ok) {
    const detail = await readUpstreamErrorDetail(runRes);
    throw sanitizeRoleError(
      isAdmin,
      `Apify run status check failed (HTTP ${runRes.status}${detail ? `: ${detail}` : ""}).`,
      "Unable to check extraction status right now. Please try again.",
      502
    );
  }

  const runData = (await runRes.json())?.data || {};
  const status = String(runData.status || "RUNNING").toUpperCase();
  const datasetId = runData.defaultDatasetId || null;

  if (TERMINAL_FAILED_STATUSES.has(status)) {
    throw sanitizeRoleError(
      isAdmin,
      `Apify run ended with status: ${status}`,
      "Extraction job failed upstream. Please try again later.",
      502
    );
  }

  if (status !== "SUCCEEDED") {
    return {
      run_id: cleanedRunId,
      status: "RUNNING",
      scraped_profiles: [],
      missing_urls: [],
      cached_profiles_count: await store.countUserProfiles(userId),
    };
  }

  let rawItems = [];
  if (datasetId) {
    let itemsRes;
    try {
      itemsRes = await fetchImpl(
        `${APIFY_API_BASE}/datasets/${encodeURIComponent(datasetId)}/items?clean=true&format=json`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${apiKey}` },
        }
      );
    } catch {
      throw sanitizeRoleError(
        isAdmin,
        "Failed to download Apify dataset items.",
        "Unable to retrieve extracted profiles. Please try again.",
        502
      );
    }

    if (!itemsRes.ok) {
      const detail = await readUpstreamErrorDetail(itemsRes);
      throw sanitizeRoleError(
        isAdmin,
        `Apify dataset download failed (HTTP ${itemsRes.status}${detail ? `: ${detail}` : ""}).`,
        "Unable to retrieve extracted profiles. Please try again.",
        502
      );
    }

    const parsed = await itemsRes.json();
    rawItems = Array.isArray(parsed) ? parsed : [];
  }

  const effectiveUrls =
    Array.isArray(job.uncached_urls) && job.uncached_urls.length > 0
      ? job.uncached_urls
      : uncachedUrls;
  const expectedEntries = effectiveUrls.map((u) => normalizeLinkedinUrl(u));
  const slugToNorm = new Map(expectedEntries.map((e) => [e.slug, e.normalizedUrl]));

  const matchedByUrl = new Map();
  const unmatchedItems = [];

  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const itemSlug = extractItemSlug(item);
    if (itemSlug && slugToNorm.has(itemSlug) && !matchedByUrl.has(slugToNorm.get(itemSlug))) {
      matchedByUrl.set(slugToNorm.get(itemSlug), item);
    } else {
      unmatchedItems.push(item);
    }
  }

  const remainingEntries = expectedEntries.filter((e) => !matchedByUrl.has(e.normalizedUrl));
  for (let i = 0; i < Math.min(remainingEntries.length, unmatchedItems.length); i += 1) {
    matchedByUrl.set(remainingEntries[i].normalizedUrl, unmatchedItems[i]);
  }

  const toPersist = [];
  const missingUrls = [];

  for (const entry of expectedEntries) {
    const item = matchedByUrl.get(entry.normalizedUrl);
    if (!item) {
      missingUrls.push(entry.normalizedUrl);
      continue;
    }
    const isErrorItem = Boolean(
      item.success === false ||
        item.error_code ||
        (item.error && !item.firstName && !item.first_name && !item.fullName && !item.name)
    );
    if (!isErrorItem) {
      toPersist.push({
        normalizedUrl: entry.normalizedUrl,
        slug: entry.slug,
        rawJson: item,
      });
    } else {
      missingUrls.push(entry.normalizedUrl);
    }
  }

  const billableCount = toPersist.length;
  const scrapedProfiles = [];
  if (billableCount > 0) {
    const fetchedAt = await store.upsertProfilesBatch(toPersist);
    await store.linkUserProfilesBatch(
      userId,
      toPersist.map((p) => p.normalizedUrl)
    );
    for (const p of toPersist) {
      scrapedProfiles.push({
        normalized_url: p.normalizedUrl,
        slug: p.slug,
        source: "live",
        fetched_at: fetchedAt,
        data: p.rawJson,
      });
    }
  }

  const newlyRecorded = await store.markScrapeJobUsageRecorded(cleanedRunId);
  if (newlyRecorded && billableCount > 0 && job.api_key_id) {
    await store.incrementApiKeyUsage(job.api_key_id, billableCount);
  }

  const quota = await buildQuotaContext(store, userRole);
  return {
    run_id: cleanedRunId,
    status: "SUCCEEDED",
    scraped_profiles: scrapedProfiles,
    missing_urls: missingUrls,
    cached_profiles_count: await store.countUserProfiles(userId),
    ...quota,
  };
}
