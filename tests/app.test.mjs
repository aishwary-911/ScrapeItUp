import assert from "node:assert/strict";
import test from "node:test";

import { handler as cacheHandler } from "../netlify/functions/cache.mjs";
import { handler as exportCsvHandler } from "../netlify/functions/export-csv.mjs";
import { handler as healthHandler } from "../netlify/functions/health.mjs";
import {
  pollAnalysisStatus,
  startAnalysis,
  verifyApifyToken,
} from "../netlify/functions/lib/apify.mjs";
import { flattenProfile, profilesToCsvString } from "../netlify/functions/lib/csv.mjs";
import { HttpError } from "../netlify/functions/lib/http.mjs";
import {
  normalizeLinkedinUrl,
  normalizeUrlList,
} from "../netlify/functions/lib/url.mjs";

const SAMPLE_PROFILE = {
  profileUrl: "https://www.linkedin.com/in/satyanadella/",
  username: "satyanadella",
  firstName: "Satya",
  lastName: "Nadella",
  fullName: "Satya Nadella",
  headline: "Chairman and CEO at Microsoft",
  jobTitle: "Chairman and CEO",
  companyName: "Microsoft",
  companyLinkedinUrl: "https://www.linkedin.com/company/microsoft/",
  industry: "Software Development",
  location: "Redmond, Washington, United States",
  country: "United States",
  followerCount: 11000000,
  connectionCount: 500,
  verified: true,
  about: "Empowering every person, and every organization.",
  positions: [
    {
      title: "Chairman and CEO",
      companyName: "Microsoft",
      startDate: "2014-02",
      current: true,
      description: "Leading Microsoft.",
    },
  ],
  educations: [
    {
      schoolName: "University of Chicago Booth School of Business",
      degree: "MBA",
      startDate: "1994",
      endDate: "1996",
    },
  ],
  skills: ["Cloud Computing", "Enterprise Software"],
  certifications: [{ name: "Example Cert", authority: "Org" }],
  languages: [{ name: "English", proficiency: "Native" }],
  honors: [{ title: "Padma Bhushan" }],
  customExtraField: "PreservedValue",
};

function makeMemoryCache() {
  const store = new Map();
  return {
    backendName: "memory",
    async get(url) {
      return store.get(url) || null;
    },
    async upsert(url, slug, data) {
      const fetched_at = new Date().toISOString();
      store.set(url, { data, fetched_at });
      return fetched_at;
    },
    async listAll() {
      return [...store.entries()].map(([normalized_url, val]) => ({
        normalized_url,
        slug: normalized_url.split("/in/")[1],
        data: val.data,
        fetched_at: val.fetched_at,
      }));
    },
    async count() {
      return store.size;
    },
    async delete(url) {
      return store.delete(url);
    },
    async clear() {
      const n = store.size;
      store.clear();
      return n;
    },
  };
}

const BASE_SETTINGS = {
  apifyApiToken: "",
  contactCompassToken: "",
  supabaseUrl: "",
  supabaseServiceRoleKey: "",
  databaseUrl: "",
  cacheTtlDays: 30,
  maxUrlsPerRun: 5,
  maxTotalChargeUsd: 0.5,
};

test("normalizeLinkedinUrl and normalizeUrlList validate and deduplicate", () => {
  const res = normalizeLinkedinUrl("linkedin.com/in/WilliamHGates/?trk=123");
  assert.equal(res.normalizedUrl, "https://www.linkedin.com/in/williamhgates");
  assert.equal(res.slug, "williamhgates");

  const list = normalizeUrlList([
    "https://www.linkedin.com/in/satyanadella/",
    "linkedin.com/in/SatyaNadella?utm=1",
  ]);
  assert.equal(list.length, 1);

  assert.throws(() => normalizeLinkedinUrl("https://example.com/in/someone"), HttpError);
  assert.throws(
    () => normalizeLinkedinUrl("https://www.linkedin.com/company/microsoft"),
    HttpError
  );
});

test("flattenProfile and profilesToCsvString preserve fields and prevent formula injection", () => {
  const flat = flattenProfile(SAMPLE_PROFILE);
  assert.equal(flat.full_name, "Satya Nadella");
  assert.equal(flat.company_name, "Microsoft");
  assert.equal(flat.skills, "Cloud Computing; Enterprise Software");
  assert.equal(flat.customExtraField, "PreservedValue");

  const dangerous = flattenProfile({
    firstName: "=cmd|'/C calc'!A0",
    followerCount: -42,
  });
  assert.equal(dangerous.first_name, "'=cmd|'/C calc'!A0");
  assert.equal(dangerous.followers, "-42");

  const csv = profilesToCsvString([
    { normalized_url: "https://www.linkedin.com/in/satyanadella", data: SAMPLE_PROFILE },
  ]);
  assert.ok(csv.includes("Satya Nadella"));
  assert.ok(csv.includes('"Empowering every person, and every organization."'));
  assert.ok(csv.includes("PreservedValue"));
});

test("BYOK requirement, verifyApifyToken, and async start + poll flow", async () => {
  const cache = makeMemoryCache();

  await assert.rejects(
    () =>
      startAnalysis({
        rawUrls: ["https://www.linkedin.com/in/satyanadella/"],
        settings: BASE_SETTINGS,
        cache,
      }),
    (err) => err instanceof HttpError && err.statusCode === 400
  );

  let runPollCount = 0;
  class MockApifyClient {
    constructor({ token }) {
      this.token = token;
    }
    user() {
      return {
        get: async () => ({ username: "demo_user", plan: { id: "FREE" } }),
      };
    }
    actor() {
      return {
        start: async (input, options) => {
          assert.equal(options.waitForFinish, 0);
          assert.equal(options.maxTotalChargeUsd, 0.5);
          assert.equal(input.urls.length, 1);
          return { id: "run_abc", status: "RUNNING", defaultDatasetId: "ds_abc" };
        },
      };
    }
    run(id) {
      return {
        get: async () => {
          runPollCount += 1;
          return {
            id,
            status: runPollCount === 1 ? "RUNNING" : "SUCCEEDED",
            defaultDatasetId: "ds_abc",
          };
        },
      };
    }
    dataset() {
      return {
        listItems: async () => ({ items: [SAMPLE_PROFILE] }),
      };
    }
  }

  const verified = await verifyApifyToken("apify_api_test", MockApifyClient);
  assert.equal(verified.valid, true);
  assert.equal(verified.username, "demo_user");

  const startRes = await startAnalysis({
    rawUrls: ["https://www.linkedin.com/in/satyanadella/"],
    settings: BASE_SETTINGS,
    cache,
    apifyToken: "apify_api_test",
    ClientCtor: MockApifyClient,
  });
  assert.equal(startRes.run_id, "run_abc");
  assert.equal(startRes.cached_profiles.length, 0);
  assert.deepEqual(startRes.uncached_urls, ["https://www.linkedin.com/in/satyanadella"]);

  const poll1 = await pollAnalysisStatus({
    runId: "run_abc",
    uncachedUrls: startRes.uncached_urls,
    settings: BASE_SETTINGS,
    cache,
    apifyToken: "apify_api_test",
    ClientCtor: MockApifyClient,
  });
  assert.equal(poll1.status, "RUNNING");

  const poll2 = await pollAnalysisStatus({
    runId: "run_abc",
    uncachedUrls: startRes.uncached_urls,
    settings: BASE_SETTINGS,
    cache,
    apifyToken: "apify_api_test",
    ClientCtor: MockApifyClient,
  });
  assert.equal(poll2.status, "SUCCEEDED");
  assert.equal(poll2.scraped_profiles.length, 1);
  assert.equal(poll2.scraped_profiles[0].data.fullName, "Satya Nadella");

  // Subsequent startAnalysis hits cache immediately with $0 cost and no token needed
  const cachedStart = await startAnalysis({
    rawUrls: ["https://www.linkedin.com/in/satyanadella?utm_source=test"],
    settings: BASE_SETTINGS,
    cache,
  });
  assert.equal(cachedStart.run_id, null);
  assert.equal(cachedStart.status, "SUCCEEDED");
  assert.equal(cachedStart.cached_profiles.length, 1);
});

test("Netlify function handlers respond with expected JSON and UTF-8 BOM CSV", async () => {
  const healthRes = await healthHandler();
  assert.equal(healthRes.statusCode, 200);
  const healthBody = JSON.parse(healthRes.body);
  assert.equal(healthBody.runtime, "netlify-functions");
  assert.equal(healthBody.byok_required, true);

  const csvRes = await exportCsvHandler({
    httpMethod: "POST",
    body: JSON.stringify({
      profiles: [
        { normalized_url: "https://www.linkedin.com/in/satyanadella", data: SAMPLE_PROFILE },
      ],
    }),
  });
  assert.equal(csvRes.statusCode, 200);
  assert.equal(csvRes.headers["Content-Type"], "text/csv; charset=utf-8");
  assert.ok(csvRes.body.startsWith("\uFEFF"));
  assert.ok(csvRes.body.includes("Satya Nadella"));

  const cacheRes = await cacheHandler({ httpMethod: "GET", queryStringParameters: {} });
  assert.equal(cacheRes.statusCode, 200);
});
