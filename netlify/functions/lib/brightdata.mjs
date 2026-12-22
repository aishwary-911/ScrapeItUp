import { formatApiKeyPublic } from "./cache.mjs";
import { decryptSecret } from "./crypto.mjs";
import { HttpError } from "./http.mjs";
import { normalizeLinkedinUrl, normalizeUrlList } from "./url.mjs";

const BRIGHTDATA_API_BASE = "https://api.brightdata.com/datasets/v3";

function matchItemUrl(item, uncachedEntries) {
  const candidates = [
    item?.input?.url,
    item?.input_url,
    item?.inputUrl,
    item?.profileUrl,
    item?.linkedinUrl,
    item?.linkedin_url,
    item?.url,
  ];
  for (const raw of candidates) {
    if (!raw || typeof raw !== "string") continue;
    try {
      const { normalizedUrl } = normalizeLinkedinUrl(raw);
      return normalizedUrl;
    } catch {
      // continue checking other fields
    }
  }
  if (item?.id && typeof item.id === "string") {
    const lowerId = item.id.toLowerCase();
    const bySlug = uncachedEntries.find((e) => e.slug === lowerId);
    if (bySlug) return bySlug.normalizedUrl;
  }
  return null;
}

export function normalizeCompanyUrl(rawUrl) {
  const cleaned = String(rawUrl || "").trim();
  if (!cleaned) return null;
  try {
    const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    const parsed = new URL(withScheme);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return null;
    const match = /^\/company\/([^/?#]+)/i.exec(parsed.pathname);
    if (!match) return null;
    const slug = decodeURIComponent(match[1]).trim().toLowerCase();
    if (!slug || /[\s<>"'`]/.test(slug)) return null;
    return {
      normalizedUrl: `https://www.linkedin.com/company/${encodeURIComponent(slug)}`,
      slug,
    };
  } catch {
    return null;
  }
}

export function extractCompanyTargetFromProfile(rawProfile) {
  if (!rawProfile || typeof rawProfile !== "object") return null;
  const currentComp =
    rawProfile.current_company && typeof rawProfile.current_company === "object"
      ? rawProfile.current_company
      : {};
  const firstExp =
    Array.isArray(rawProfile.experience) && rawProfile.experience[0]
      ? rawProfile.experience[0]
      : {};

  const urlCandidates = [
    currentComp.link,
    currentComp.url,
    rawProfile.current_company_url,
    firstExp.url,
    firstExp.company_url,
  ];
  for (const candidate of urlCandidates) {
    const norm = normalizeCompanyUrl(candidate);
    if (norm) return norm;
  }

  const slugId =
    currentComp.company_id ||
    rawProfile.current_company_company_id ||
    firstExp.company_id ||
    "";
  if (slugId && typeof slugId === "string" && !/[\s/?#<>]/.test(slugId)) {
    return {
      normalizedUrl: `https://www.linkedin.com/company/${encodeURIComponent(slugId.trim().toLowerCase())}`,
      slug: slugId.trim().toLowerCase(),
    };
  }
  return null;
}

function parseSnapshotBody(rawText) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === "object") return [parsed];
    return [];
  } catch {
    const items = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean) continue;
      try {
        items.push(JSON.parse(clean));
      } catch {
        // skip malformed line
      }
    }
    return items;
  }
}

async function readUpstreamErrorDetail(res) {
  try {
    const text = await res.text();
    if (!text) return "";
    try {
      const obj = JSON.parse(text);
      return String(obj.error || obj.message || obj.detail || "").slice(0, 200);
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
 * Lightweight token check restricted to Admin Key Management (never callable by normal users).
 */
export async function verifyBrightDataKey(rawKey, datasetId, fetchImpl = fetch) {
  const key = String(rawKey || "").trim();
  if (!key || key.length < 12) {
    throw new HttpError(400, "Enter a valid Bright Data API key.");
  }
  const safeDataset = String(datasetId || "gd_l1viktl72bvl7bjuj0").trim();
  if (!/^gd_[a-zA-Z0-9_]+$/.test(safeDataset)) {
    throw new HttpError(400, "Invalid dataset ID format (expected gd_...).");
  }

  let res;
  try {
    res = await fetchImpl(
      `${BRIGHTDATA_API_BASE}/snapshots?dataset_id=${encodeURIComponent(safeDataset)}&status=ready`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${key}` },
      }
    );
  } catch {
    throw new HttpError(502, "Could not reach Bright Data API. Check network connectivity.");
  }

  if (res.status === 401 || res.status === 403) {
    throw new HttpError(401, "Bright Data rejected this API key (unauthorized).");
  }
  if (!res.ok) {
    const detail = await readUpstreamErrorDetail(res);
    throw new HttpError(
      502,
      `Bright Data validation returned HTTP ${res.status}${detail ? `: ${detail}` : ""}`
    );
  }
  return { valid: true, dataset_id: safeDataset };
}

/**
 * Build safe status summary returned to clients.
 * Normal users receive ONLY a boolean limit_reached flag — ZERO provider or key info.
 */
export async function buildQuotaContext(store, userRole) {
  const isAdmin = userRole === "admin";
  let activeRow = null;
  try {
    activeRow = await store.getActiveApiKey();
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
            api_keys_count: (await store.listApiKeys()).length,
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
    const all = await store.listApiKeys();
    ctx.active_key_summary = pub;
    ctx.api_keys_count = all.length;
    ctx.has_alternative_keys = all.length > 1;
  }
  return ctx;
}

async function triggerBrightDataSnapshot({
  urls,
  datasetId,
  activeKeyRow,
  userRole,
  settings,
  fetchImpl,
}) {
  const isAdmin = userRole === "admin";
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

  if (keyInfo.total_used + urls.length > keyInfo.monthly_limit) {
    throw sanitizeRoleError(
      isAdmin,
      `Active key "${keyInfo.name}" has only ${keyInfo.remaining} profile(s) remaining this month (${keyInfo.total_used}/${keyInfo.monthly_limit}), but this batch needs ${urls.length}. Reduce batch size or switch to another key.`,
      "This batch exceeds the remaining monthly extraction allowance. Please try fewer URLs or contact your administrator.",
      429,
      { limit_reached: keyInfo.remaining === 0 }
    );
  }

  const apiKey = decryptSecret(activeKeyRow.key_ciphertext, settings);

  let res;
  try {
    res = await fetchImpl(
      `${BRIGHTDATA_API_BASE}/trigger?dataset_id=${encodeURIComponent(datasetId)}&include_errors=true`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(urls.map((u) => ({ url: u }))),
      }
    );
  } catch {
    throw sanitizeRoleError(
      isAdmin,
      "Failed to connect to Bright Data trigger endpoint.",
      "Extraction service could not be reached. Please try again shortly.",
      502
    );
  }

  if (res.status === 401 || res.status === 403) {
    throw sanitizeRoleError(
      isAdmin,
      `Bright Data rejected active key "${keyInfo.name}" (HTTP ${res.status}). Check or switch keys in API Keys.`,
      "Extraction service is temporarily unavailable. Please contact your administrator.",
      502
    );
  }

  if (res.status === 402 || res.status === 429) {
    const detail = await readUpstreamErrorDetail(res);
    throw sanitizeRoleError(
      isAdmin,
      `Active key "${keyInfo.name}" hit a quota or rate limit (HTTP ${res.status}${detail ? `: ${detail}` : ""}). Switch keys to avoid penalties.`,
      "Monthly extraction limit has been reached. Please contact your administrator.",
      429,
      { limit_reached: true }
    );
  }

  if (!res.ok) {
    const detail = await readUpstreamErrorDetail(res);
    throw sanitizeRoleError(
      isAdmin,
      `Bright Data trigger failed (HTTP ${res.status}${detail ? `: ${detail}` : ""}).`,
      "Unable to start extraction right now. Please try again later.",
      502
    );
  }

  let triggerPayload;
  try {
    triggerPayload = await res.json();
  } catch {
    throw sanitizeRoleError(
      isAdmin,
      "Bright Data returned invalid JSON from trigger endpoint.",
      "Unable to start extraction right now. Please try again later.",
      502
    );
  }

  const snapshotId = String(triggerPayload?.snapshot_id || "").trim();
  if (!snapshotId) {
    throw sanitizeRoleError(
      isAdmin,
      "Bright Data did not return a snapshot_id.",
      "Unable to start extraction right now. Please try again later.",
      502
    );
  }

  return snapshotId;
}

/**
 * Attach already-cached company records onto profiles and collect any uncached company URLs.
 */
async function resolveCompaniesFromCache(profiles, store, settings) {
  const uncachedCompanyUrls = new Set();
  for (const profile of profiles) {
    if (profile.data?._company) continue;
    const target = extractCompanyTargetFromProfile(profile.data);
    if (!target) continue;
    const cachedCompany = await store.getCachedProfile(target.normalizedUrl, settings.cacheTtlDays);
    if (cachedCompany) {
      profile.data = { ...profile.data, _company: cachedCompany.data };
    } else {
      uncachedCompanyUrls.add(target.normalizedUrl);
    }
  }
  return [...uncachedCompanyUrls];
}

async function tryStartCompanyEnrichment({
  profiles,
  userId,
  userRole,
  settings,
  store,
  fetchImpl,
}) {
  const uncachedCompanyUrls = await resolveCompaniesFromCache(profiles, store, settings);
  if (uncachedCompanyUrls.length === 0) {
    return { companyRunId: null, companyUrls: [] };
  }

  const activeKeyRow = await store.getActiveApiKey();
  if (!activeKeyRow) {
    return { companyRunId: null, companyUrls: [] };
  }

  // Respect monthly quota strictly; if batch wouldn't fit, gracefully skip company enrichment rather than failing person data.
  const pub = formatApiKeyPublic(activeKeyRow);
  if (pub.limit_reached || pub.total_used + uncachedCompanyUrls.length > pub.monthly_limit) {
    return { companyRunId: null, companyUrls: [] };
  }

  const companyDatasetId = settings.brightDataCompanyDatasetId || "gd_l1vikfnt1wgvvqz95w";
  const snapshotId = await triggerBrightDataSnapshot({
    urls: uncachedCompanyUrls,
    datasetId: companyDatasetId,
    activeKeyRow,
    userRole,
    settings,
    fetchImpl,
  });

  await store.createScrapeJob({
    snapshotId,
    userId,
    apiKeyId: activeKeyRow.id,
    uncachedUrls: uncachedCompanyUrls,
  });

  return { companyRunId: snapshotId, companyUrls: uncachedCompanyUrls };
}

/**
 * Step 1 (Netlify-safe async trigger): check cache, enforce monthly key limit, trigger Bright Data snapshot.
 */
export async function startAnalysis({
  rawUrls,
  userId,
  userRole = "user",
  settings,
  store,
  bypassCache = false,
  enrichCompany = false,
  fetchImpl = fetch,
}) {
  const isAdmin = userRole === "admin";
  const entries = normalizeUrlList(rawUrls);
  if (entries.length > settings.maxUrlsPerRun) {
    throw new HttpError(
      400,
      `Maximum ${settings.maxUrlsPerRun} profiles per extraction batch.`
    );
  }

  const cachedProfiles = [];
  const uncachedEntries = [];

  for (const entry of entries) {
    if (!bypassCache) {
      const cached = await store.getCachedProfile(entry.normalizedUrl, settings.cacheTtlDays);
      if (cached) {
        await store.linkUserProfile(userId, entry.normalizedUrl);
        cachedProfiles.push({
          normalized_url: entry.normalizedUrl,
          slug: entry.slug,
          source: "cache",
          fetched_at: cached.fetched_at,
          data: cached.data,
        });
        continue;
      }
    }
    uncachedEntries.push(entry);
  }

  const orderedUrls = entries.map((e) => e.normalizedUrl);

  // All requested URLs served from cache — zero upstream API calls unless enrichCompany needs uncached company pages.
  if (uncachedEntries.length === 0) {
    let companyRun = { companyRunId: null, companyUrls: [] };
    if (enrichCompany && cachedProfiles.length > 0) {
      companyRun = await tryStartCompanyEnrichment({
        profiles: cachedProfiles,
        userId,
        userRole,
        settings,
        store,
        fetchImpl,
      });
    }

    const quota = await buildQuotaContext(store, userRole);
    return {
      run_id: null,
      company_run_id: companyRun.companyRunId,
      company_urls: companyRun.companyUrls,
      status: companyRun.companyRunId ? "COMPANY_RUNNING" : "SUCCEEDED",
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
      "No active Bright Data API key is configured. Add and activate a key in API Keys.",
      "Extraction service is temporarily unavailable. Please contact your administrator.",
      503
    );
  }

  const datasetId = settings.brightDataDatasetId || "gd_l1viktl72bvl7bjuj0";
  const uncachedUrls = uncachedEntries.map((e) => e.normalizedUrl);
  const snapshotId = await triggerBrightDataSnapshot({
    urls: uncachedUrls,
    datasetId,
    activeKeyRow,
    userRole,
    settings,
    fetchImpl,
  });

  await store.createScrapeJob({
    snapshotId,
    userId,
    apiKeyId: activeKeyRow.id,
    uncachedUrls,
  });

  const quota = await buildQuotaContext(store, userRole);
  return {
    run_id: snapshotId,
    status: "RUNNING",
    ordered_urls: orderedUrls,
    cached_profiles: cachedProfiles,
    uncached_urls: uncachedUrls,
    cached_profiles_count: await store.countUserProfiles(userId),
    ...quota,
  };
}

/**
 * Step 2 (poll progress): checks Bright Data snapshot status for either People ("person") or Company ("company").
 */
export async function pollAnalysisStatus({
  runId,
  uncachedUrls = [],
  userId,
  userRole = "user",
  settings,
  store,
  mode = "person",
  enrichCompany = false,
  fetchImpl = fetch,
}) {
  const isAdmin = userRole === "admin";
  const snapshotId = String(runId || "").trim();
  if (!snapshotId || snapshotId.length > 160 || !/^[A-Za-z0-9_-]+$/.test(snapshotId)) {
    throw new HttpError(400, "Invalid extraction job ID.");
  }

  const job = await store.getScrapeJob(snapshotId);
  if (!job) {
    throw new HttpError(404, "Extraction job not found.");
  }
  if (job.user_id !== userId && !isAdmin) {
    throw new HttpError(403, "Forbidden: you cannot access another user's extraction job.");
  }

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

  let progRes;
  try {
    progRes = await fetchImpl(
      `${BRIGHTDATA_API_BASE}/progress/${encodeURIComponent(snapshotId)}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}` },
      }
    );
  } catch {
    throw sanitizeRoleError(
      isAdmin,
      "Failed to reach Bright Data progress endpoint.",
      "Unable to check extraction status right now. Please try again.",
      502
    );
  }

  if (!progRes.ok) {
    const detail = await readUpstreamErrorDetail(progRes);
    throw sanitizeRoleError(
      isAdmin,
      `Bright Data progress check failed (HTTP ${progRes.status}${detail ? `: ${detail}` : ""}).`,
      "Unable to check extraction status right now. Please try again.",
      502
    );
  }

  const progress = await progRes.json();
  const status = String(progress?.status || "").toLowerCase();

  if (status === "failed" || status === "canceled" || status === "cancelled") {
    throw sanitizeRoleError(
      isAdmin,
      `Bright Data snapshot ${status}${progress?.error ? `: ${progress.error}` : ""}.`,
      "Extraction job failed upstream. Please try again later.",
      502
    );
  }

  if (status !== "ready") {
    return {
      run_id: snapshotId,
      status: mode === "company" ? "COMPANY_RUNNING" : "RUNNING",
      scraped_profiles: [],
      missing_urls: [],
      cached_profiles_count: await store.countUserProfiles(userId),
    };
  }

  let snapRes;
  try {
    snapRes = await fetchImpl(
      `${BRIGHTDATA_API_BASE}/snapshot/${encodeURIComponent(snapshotId)}?format=json`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}` },
      }
    );
  } catch {
    throw sanitizeRoleError(
      isAdmin,
      "Failed to download Bright Data snapshot.",
      "Unable to retrieve extracted profiles. Please try again.",
      502
    );
  }

  if (!snapRes.ok) {
    const detail = await readUpstreamErrorDetail(snapRes);
    throw sanitizeRoleError(
      isAdmin,
      `Bright Data snapshot download failed (HTTP ${snapRes.status}${detail ? `: ${detail}` : ""}).`,
      "Unable to retrieve extracted profiles. Please try again.",
      502
    );
  }

  const rawText = await snapRes.text();
  const rawItems = parseSnapshotBody(rawText);

  const effectiveUrls =
    Array.isArray(job.uncached_urls) && job.uncached_urls.length > 0
      ? job.uncached_urls
      : uncachedUrls;

  // -------- Company enrichment completion --------
  if (mode === "company") {
    const companyEntries = effectiveUrls
      .map((u) => normalizeCompanyUrl(u))
      .filter(Boolean);
    const enrichedCompanies = {};
    let billableCount = 0;

    for (const item of rawItems) {
      if (!item || typeof item !== "object" || item.error_code) continue;
      const candUrls = [item?.input?.url, item?.input_url, item?.url];
      let matched = null;
      for (const c of candUrls) {
        matched = normalizeCompanyUrl(c);
        if (matched) break;
      }
      if (!matched && item.id) {
        matched = companyEntries.find((e) => e.slug === String(item.id).toLowerCase()) || null;
      }
      if (!matched && companyEntries.length === 1) {
        matched = companyEntries[0];
      }
      if (!matched) continue;

      billableCount += 1;
      await store.upsertProfile(matched.normalizedUrl, matched.slug, item);
      enrichedCompanies[matched.normalizedUrl] = item;
    }

    const newlyRecorded = await store.markScrapeJobUsageRecorded(snapshotId);
    if (newlyRecorded && billableCount > 0 && job.api_key_id) {
      await store.incrementApiKeyUsage(job.api_key_id, billableCount);
    }

    const quota = await buildQuotaContext(store, userRole);
    return {
      run_id: snapshotId,
      status: "SUCCEEDED",
      enriched_companies: enrichedCompanies,
      scraped_profiles: [],
      missing_urls: [],
      cached_profiles_count: await store.countUserProfiles(userId),
      ...quota,
    };
  }

  // -------- People profiles completion --------
  const uncachedEntries = effectiveUrls.map((u) => normalizeLinkedinUrl(u));
  const matchedByUrl = new Map();

  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const normUrl = matchItemUrl(item, uncachedEntries);
    if (normUrl && !matchedByUrl.has(normUrl)) {
      matchedByUrl.set(normUrl, item);
    }
  }

  if (uncachedEntries.length === 1 && matchedByUrl.size === 0 && rawItems.length > 0) {
    matchedByUrl.set(uncachedEntries[0].normalizedUrl, rawItems[0]);
  }

  const scrapedProfiles = [];
  const missingUrls = [];
  let billableCount = 0;

  for (const entry of uncachedEntries) {
    const item = matchedByUrl.get(entry.normalizedUrl);
    if (!item) {
      missingUrls.push(entry.normalizedUrl);
      continue;
    }
    const isErrorItem = Boolean(item.error_code || (item.error && !item.name && !item.full_name));
    if (!isErrorItem) {
      billableCount += 1;
      const fetchedAt = await store.upsertProfile(entry.normalizedUrl, entry.slug, item);
      await store.linkUserProfile(userId, entry.normalizedUrl);
      scrapedProfiles.push({
        normalized_url: entry.normalizedUrl,
        slug: entry.slug,
        source: "live",
        fetched_at: fetchedAt,
        data: item,
      });
    } else {
      missingUrls.push(entry.normalizedUrl);
    }
  }

  const newlyRecorded = await store.markScrapeJobUsageRecorded(snapshotId);
  if (newlyRecorded && billableCount > 0 && job.api_key_id) {
    await store.incrementApiKeyUsage(job.api_key_id, billableCount);
  }

  let companyRun = { companyRunId: null, companyUrls: [] };
  if (enrichCompany && scrapedProfiles.length > 0) {
    companyRun = await tryStartCompanyEnrichment({
      profiles: scrapedProfiles,
      userId,
      userRole,
      settings,
      store,
      fetchImpl,
    });
  }

  const quota = await buildQuotaContext(store, userRole);
  return {
    run_id: snapshotId,
    company_run_id: companyRun.companyRunId,
    company_urls: companyRun.companyUrls,
    status: companyRun.companyRunId ? "COMPANY_RUNNING" : "SUCCEEDED",
    scraped_profiles: scrapedProfiles,
    missing_urls: missingUrls,
    cached_profiles_count: await store.countUserProfiles(userId),
    ...quota,
  };
}
