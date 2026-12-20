import { ApifyClient } from "apify-client";

import { HttpError } from "./http.mjs";
import { normalizeLinkedinUrl, normalizeUrlList } from "./url.mjs";

export const ACTOR_ID = "supreme_coder/linkedin-profile-scraper";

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
  return token;
}

export async function verifyApifyToken(token, ClientCtor = ApifyClient) {
  const cleaned = String(token || "").trim();
  if (!cleaned) {
    throw new HttpError(400, "Please paste an Apify API token to verify.");
  }
  const client = new ClientCtor({ token: cleaned });
  let userInfo;
  try {
    userInfo = await client.user().get();
  } catch (err) {
    throw new HttpError(401, `Invalid Apify token: ${err?.message || err}`);
  }
  if (!userInfo) {
    throw new HttpError(401, "Could not verify Apify token.");
  }
  return {
    valid: true,
    username: userInfo.username || "",
    email: userInfo.email || "",
    plan_id: userInfo.plan?.id || "",
  };
}

/**
 * Step 1 (fast, <1.5s): Check cache for hits and start Apify asynchronously for misses.
 */
export async function startAnalysis({
  rawUrls,
  settings,
  cache,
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
      const hit = await cache.get(normalizedUrl, settings.cacheTtlDays);
      if (hit) {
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
      cached_profiles_count: await cache.count(),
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
    const code = typeof err?.statusCode === "number" ? err.statusCode : 502;
    throw new HttpError(code, `Apify start error: ${err?.message || err}`);
  }

  if (!run?.id) {
    throw new HttpError(502, "Apify did not return a run ID.");
  }

  return {
    status: run.status || "RUNNING",
    run_id: run.id,
    dataset_id: run.defaultDatasetId || null,
    dataset_url: run.defaultDatasetId
      ? `https://console.apify.com/storage/datasets/${run.defaultDatasetId}`
      : null,
    cached_profiles: cachedProfiles,
    uncached_urls: uncachedEntries.map((e) => e.normalizedUrl),
    ordered_urls: entries.map((e) => e.normalizedUrl),
    cached_profiles_count: await cache.count(),
  };
}

/**
 * Step 2 (fast, <2s): Poll run status; when SUCCEEDED, collect items & save to cache.
 */
export async function pollAnalysisStatus({
  runId,
  uncachedUrls = [],
  settings,
  cache,
  apifyToken = "",
  ClientCtor = ApifyClient,
}) {
  if (!runId || !String(runId).trim()) {
    throw new HttpError(400, "run_id is required.");
  }

  const effectiveToken = resolveToken(apifyToken, settings);
  const client = new ClientCtor({ token: effectiveToken });

  let run;
  try {
    run = await client.run(String(runId).trim()).get();
  } catch (err) {
    const code = typeof err?.statusCode === "number" ? err.statusCode : 502;
    throw new HttpError(code, `Apify status check failed: ${err?.message || err}`);
  }

  if (!run) {
    throw new HttpError(404, "Apify run not found.");
  }

  const status = run.status || "RUNNING";
  const datasetId = run.defaultDatasetId || null;
  const datasetUrl = datasetId
    ? `https://console.apify.com/storage/datasets/${datasetId}`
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
  for (const raw of uncachedUrls) {
    try {
      expectedEntries.push(normalizeLinkedinUrl(raw));
    } catch {
      // ignore invalid fallback entries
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
      const fetchedAt = await cache.upsert(normUrl, itemSlug, item);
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
    const fetchedAt = await cache.upsert(normalizedUrl, slug, item);
    matchedByUrl.set(normalizedUrl, {
      normalized_url: normalizedUrl,
      slug,
      source: "apify",
      fetched_at: fetchedAt,
      data: item,
    });
  }

  // If uncachedUrls wasn't supplied, preserve any raw items directly.
  if (expectedEntries.length === 0) {
    for (const item of unmatchedItems) {
      const slug = extractItemSlug(item) || "profile";
      const normUrl = `https://www.linkedin.com/in/${slug}`;
      const fetchedAt = await cache.upsert(normUrl, slug, item);
      matchedByUrl.set(normUrl, {
        normalized_url: normUrl,
        slug,
        source: "apify",
        fetched_at: fetchedAt,
        data: item,
      });
    }
  }

  const scrapedProfiles = [];
  const missingUrls = [];
  if (expectedEntries.length > 0) {
    for (const { normalizedUrl } of expectedEntries) {
      if (matchedByUrl.has(normalizedUrl)) {
        scrapedProfiles.push(matchedByUrl.get(normalizedUrl));
      } else {
        missingUrls.push(normalizedUrl);
      }
    }
  } else {
    scrapedProfiles.push(...matchedByUrl.values());
  }

  return {
    status: "SUCCEEDED",
    run_id: run.id,
    dataset_id: datasetId,
    dataset_url: datasetUrl,
    scraped_profiles: scrapedProfiles,
    missing_urls: missingUrls,
    cached_profiles_count: await cache.count(),
  };
}
