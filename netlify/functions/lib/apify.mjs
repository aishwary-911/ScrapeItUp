import { ApifyClient } from "apify-client";

import { HttpError } from "./http.mjs";
import { normalizeLinkedinUrl, normalizeUrlList } from "./url.mjs";

export const ACTOR_ID = "supreme_coder/linkedin-profile-scraper";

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

  for (const key of ["inputUrl", "profileUrl", "linkedinUrl", "url"]) {
    const val = item[key];
    if (typeof val === "string" && val.trim()) {
      try {
        return normalizeLinkedinUrl(val).slug;
      } catch {
        // continue checking other fields
      }
    }
  }

  for (const key of ["username", "publicIdentifier"]) {
    const val = item[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim().toLowerCase();
    }
  }
  return null;
}

function resolveToken(userToken, settings) {
  const token = String(userToken || "").trim() || settings.apifyApiToken;
  if (!token) {
    throw new HttpError(
      400,
      "BYOK required: paste your free Apify API token in the UI to scrape uncached profiles."
    );
  }
  if (token.length > 256 || /\s/.test(token)) {
    throw new HttpError(400, "Invalid Apify API token format.");
  }
  return token;
}

export async function verifyApifyToken(token, ClientCtor = ApifyClient) {
  const cleaned = String(token || "").trim();
  if (!cleaned || cleaned.length > 256 || /\s/.test(cleaned)) {
    throw new HttpError(400, "Enter a valid Apify API token.");
  }
  const client = new ClientCtor({ token: cleaned });
  let userInfo;
  try {
    userInfo = await client.user().get();
  } catch (err) {
    const status = err?.statusCode;
    if (status === 403) {
      // Scoped Apify tokens may lack users:read; test runs:read before rejecting.
      try {
        await client.runs().list({ limit: 1 });
        return { valid: true, username: "scoped-token", plan_id: "" };
      } catch {
        throw new HttpError(
          403,
          "Token lacks required Apify permissions. Use your Personal API token."
        );
      }
    }
    if (status === 401 || err?.type === "user-or-token-not-found") {
      throw new HttpError(
        401,
        "Invalid or expired Apify API token. Copy your Personal API token (apify_api_...) from Apify Console -> Settings -> API & Integrations."
      );
    }
    throw new HttpError(502, "Could not reach Apify API. Check your network and try again.");
  }
  if (!userInfo) {
    throw new HttpError(401, "Could not verify Apify token.");
  }
  return {
    valid: true,
    username: userInfo.username || "",
    plan_id: userInfo.plan?.id || "",
  };
}

/**
 * Step 1: Check global cache for hits (linking hits to the user), start Apify async for misses.
 */
export async function startAnalysis({
  rawUrls,
  userId,
  settings,
  store,
  apifyToken = "",
  scrapeCompany = false,
  findContacts = false,
  contactCompassToken = "",
  bypassCache = false,
  ClientCtor = ApifyClient,
}) {
  const entries = normalizeUrlList(rawUrls);
  const cachedProfiles = [];
  const uncachedEntries = [];

  for (const { normalizedUrl, slug } of entries) {
    if (!bypassCache) {
      const hit = await store.getCachedProfile(normalizedUrl, settings.cacheTtlDays);
      if (hit) {
        if (userId) {
          await store.linkUserProfile(userId, normalizedUrl);
        }
        cachedProfiles.push({
          normalized_url: normalizedUrl,
          slug,
          source: "cache",
          fetched_at: hit.fetched_at,
          data: hit.data,
        });
        continue;
      }
    }
    uncachedEntries.push({ normalizedUrl, slug });
  }

  if (uncachedEntries.length === 0) {
    return {
      status: "SUCCEEDED",
      run_id: null,
      dataset_id: null,
      dataset_url: null,
      cached_profiles: cachedProfiles,
      uncached_urls: [],
      ordered_urls: entries.map((e) => e.normalizedUrl),
      cached_profiles_count: userId ? await store.countUserProfiles(userId) : 0,
    };
  }

  if (uncachedEntries.length > settings.maxUrlsPerRun) {
    throw new HttpError(
      400,
      `Batch limit exceeded: ${uncachedEntries.length} uncached URLs requested, but MAX_URLS_PER_RUN is ${settings.maxUrlsPerRun}.`
    );
  }

  const effectiveToken = resolveToken(apifyToken, settings);
  const effectiveCompass =
    String(contactCompassToken || "").trim() || settings.contactCompassToken;

  const runInput = {
    urls: uncachedEntries.map((e) => ({ url: e.normalizedUrl })),
    scrapeCompany: Boolean(scrapeCompany),
    findContacts: Boolean(findContacts),
    "findContacts.contactCompassToken": effectiveCompass,
  };

  const client = new ClientCtor({ token: effectiveToken });
  let run;
  try {
    run = await client.actor(ACTOR_ID).start(runInput, {
      maxTotalChargeUsd: settings.maxTotalChargeUsd,
      waitForFinish: 0,
    });
  } catch (err) {
    const code =
      typeof err?.statusCode === "number" && err.statusCode >= 400 && err.statusCode < 500
        ? err.statusCode
        : 502;
    throw new HttpError(code, "Apify could not start the scrape run. Check your token and quota.");
  }

  if (!run?.id) {
    throw new HttpError(502, "Apify did not return a run ID.");
  }

  return {
    status: run.status || "RUNNING",
    run_id: run.id,
    dataset_id: run.defaultDatasetId || null,
    dataset_url: run.defaultDatasetId
      ? `https://console.apify.com/storage/datasets/${encodeURIComponent(run.defaultDatasetId)}`
      : null,
    cached_profiles: cachedProfiles,
    uncached_urls: uncachedEntries.map((e) => e.normalizedUrl),
    ordered_urls: entries.map((e) => e.normalizedUrl),
    cached_profiles_count: userId ? await store.countUserProfiles(userId) : 0,
  };
}

/**
 * Step 2: Poll run status; when SUCCEEDED, collect items, cache, and link to userId.
 */
export async function pollAnalysisStatus({
  runId,
  uncachedUrls = [],
  userId,
  settings,
  store,
  apifyToken = "",
  ClientCtor = ApifyClient,
}) {
  const cleanedRunId = String(runId || "").trim();
  if (!RUN_ID_RE.test(cleanedRunId)) {
    throw new HttpError(400, "Invalid run_id format.");
  }

  const effectiveToken = resolveToken(apifyToken, settings);
  const client = new ClientCtor({ token: effectiveToken });

  let run;
  try {
    run = await client.run(cleanedRunId).get();
  } catch {
    throw new HttpError(502, "Failed to fetch Apify run status.");
  }

  if (!run) {
    throw new HttpError(404, "Apify run not found.");
  }

  const status = run.status || "RUNNING";
  const datasetId = run.defaultDatasetId || null;
  const datasetUrl = datasetId
    ? `https://console.apify.com/storage/datasets/${encodeURIComponent(datasetId)}`
    : null;

  if (TERMINAL_FAILED_STATUSES.has(status)) {
    throw new HttpError(502, `Apify run ended with status: ${status}`);
  }

  if (status !== "SUCCEEDED") {
    return {
      status,
      run_id: run.id,
      dataset_id: datasetId,
      dataset_url: datasetUrl,
      scraped_profiles: [],
      missing_urls: [],
    };
  }

  const expectedEntries = [];
  for (const raw of uncachedUrls.slice(0, 50)) {
    try {
      expectedEntries.push(normalizeLinkedinUrl(raw));
    } catch {
      // ignore malformed hint entries
    }
  }

  const { items = [] } = datasetId
    ? await client.dataset(datasetId).listItems()
    : { items: [] };

  const slugToNorm = new Map(expectedEntries.map((e) => [e.slug, e.normalizedUrl]));
  const matchedByUrl = new Map();
  const unmatchedItems = [];

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const itemSlug = extractItemSlug(item);
    if (itemSlug && slugToNorm.has(itemSlug)) {
      const normUrl = slugToNorm.get(itemSlug);
      const fetchedAt = await store.upsertProfile(normUrl, itemSlug, item);
      if (userId) await store.linkUserProfile(userId, normUrl);
      matchedByUrl.set(normUrl, {
        normalized_url: normUrl,
        slug: itemSlug,
        source: "apify",
        fetched_at: fetchedAt,
        data: item,
      });
    } else {
      unmatchedItems.push(item);
    }
  }

  const remainingEntries = expectedEntries.filter(
    (e) => !matchedByUrl.has(e.normalizedUrl)
  );
  for (let i = 0; i < Math.min(remainingEntries.length, unmatchedItems.length); i += 1) {
    const { normalizedUrl, slug } = remainingEntries[i];
    const item = unmatchedItems[i];
    const fetchedAt = await store.upsertProfile(normalizedUrl, slug, item);
    if (userId) await store.linkUserProfile(userId, normalizedUrl);
    matchedByUrl.set(normalizedUrl, {
      normalized_url: normalizedUrl,
      slug,
      source: "apify",
      fetched_at: fetchedAt,
      data: item,
    });
  }

  const scrapedProfiles = [];
  const missingUrls = [];
  for (const { normalizedUrl } of expectedEntries) {
    if (matchedByUrl.has(normalizedUrl)) {
      scrapedProfiles.push(matchedByUrl.get(normalizedUrl));
    } else {
      missingUrls.push(normalizedUrl);
    }
  }

  return {
    status: "SUCCEEDED",
    run_id: run.id,
    dataset_id: datasetId,
    dataset_url: datasetUrl,
    scraped_profiles: scrapedProfiles,
    missing_urls: missingUrls,
    cached_profiles_count: userId ? await store.countUserProfiles(userId) : 0,
  };
}
