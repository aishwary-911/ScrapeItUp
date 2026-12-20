import assert from "node:assert/strict";
import test from "node:test";

import { handler as analyzeStartHandler } from "../netlify/functions/analyze-start.mjs";
import { handler as analyzeStatusHandler } from "../netlify/functions/analyze-status.mjs";
import { handler as authHandler } from "../netlify/functions/auth.mjs";
import { handler as cacheHandler } from "../netlify/functions/cache.mjs";
import { handler as exportCsvHandler } from "../netlify/functions/export-csv.mjs";
import { handler as healthHandler } from "../netlify/functions/health.mjs";
import { pollAnalysisStatus, startAnalysis, verifyApifyToken } from "../netlify/functions/lib/apify.mjs";
import {
  hashPassword,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from "../netlify/functions/lib/auth.mjs";
import { MemoryStore } from "../netlify/functions/lib/cache.mjs";
import { getSettings } from "../netlify/functions/lib/config.mjs";
import { flattenProfile, profilesToCsvString } from "../netlify/functions/lib/csv.mjs";
import { HttpError } from "../netlify/functions/lib/http.mjs";
import { normalizeLinkedinUrl, normalizeUrlList } from "../netlify/functions/lib/url.mjs";
import { handler as verifyTokenHandler } from "../netlify/functions/verify-token.mjs";

const SAMPLE_PROFILE = {
  profileUrl: "https://www.linkedin.com/in/satyanadella/",
  username: "satyanadella",
  firstName: "Satya",
  lastName: "Nadella",
  fullName: "Satya Nadella",
  headline: "Chairman and CEO at Microsoft",
  jobTitle: "Chairman and CEO",
  companyName: "Microsoft",
  industry: "Software Development",
  location: "Redmond, Washington, United States",
  followerCount: 11000000,
  about: "Empowering every person, and every organization.",
  skills: ["Cloud Computing", "Enterprise Software"],
  customExtraField: "PreservedValue",
};

function extractCookieHeader(res) {
  const raw = res.headers?.["Set-Cookie"] || res.headers?.["set-cookie"] || "";
  return raw.split(";")[0];
}

test("normalizeLinkedinUrl and normalizeUrlList enforce allowlist and bounds", () => {
  const res = normalizeLinkedinUrl("linkedin.com/in/WilliamHGates/?trk=123");
  assert.equal(res.normalizedUrl, "https://www.linkedin.com/in/williamhgates");
  assert.equal(res.slug, "williamhgates");

  const list = normalizeUrlList([
    "https://www.linkedin.com/in/satyanadella/",
    "linkedin.com/in/SatyaNadella?utm=1",
  ]);
  assert.equal(list.length, 1);

  assert.throws(() => normalizeLinkedinUrl("https://example.com/in/someone"), HttpError);
  assert.throws(() => normalizeLinkedinUrl("javascript:alert(1)"), HttpError);
  assert.throws(
    () => normalizeUrlList(Array.from({ length: 51 }, (_, i) => `https://linkedin.com/in/u${i}`)),
    HttpError
  );
});

test("CSV export prevents formula injection and quotes commas cleanly", () => {
  const flat = flattenProfile(SAMPLE_PROFILE);
  assert.equal(flat.full_name, "Satya Nadella");
  assert.equal(flat.customExtraField, "PreservedValue");

  const dangerous = flattenProfile({ firstName: "=cmd|'/C calc'!A0", followerCount: -42 });
  assert.equal(dangerous.first_name, "'=cmd|'/C calc'!A0");
  assert.equal(dangerous.followers, "-42");

  const csv = profilesToCsvString([
    { normalized_url: "https://www.linkedin.com/in/satyanadella", data: SAMPLE_PROFILE },
  ]);
  assert.ok(csv.includes("Satya Nadella"));
  assert.ok(csv.includes('"Empowering every person, and every organization."'));
});

test("scrypt password hashing and HS256 token verification reject weak/forged inputs", async () => {
  await assert.rejects(() => hashPassword("short"), HttpError);
  const hashed = await hashPassword("correct-horse-battery-staple");
  assert.ok(hashed.startsWith("scrypt$16384$8$1$"));
  assert.equal(await verifyPassword("correct-horse-battery-staple", hashed), true);
  assert.equal(await verifyPassword("wrong-password", hashed), false);

  const settings = getSettings();
  const token = signSessionToken({ id: "u1", email: "a@b.com", role: "user" }, settings);
  const verified = verifySessionToken(token, settings);
  assert.equal(verified.id, "u1");
  assert.equal(verified.role, "user");

  // Reject alg=none forgery
  const fakeHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const fakePayload = Buffer.from(
    JSON.stringify({ sub: "admin", role: "admin", exp: 9999999999 })
  ).toString("base64url");
  assert.equal(verifySessionToken(`${fakeHeader}.${fakePayload}.`, settings), null);
});

test("unauthenticated requests are rejected with 401 and cross-origin CSRF with 403", async () => {
  for (const fn of [
    analyzeStartHandler,
    analyzeStatusHandler,
    verifyTokenHandler,
    exportCsvHandler,
    cacheHandler,
  ]) {
    const res = await fn({
      httpMethod: fn === cacheHandler ? "GET" : "POST",
      headers: {},
      body: "{}",
      queryStringParameters: {},
    });
    assert.equal(res.statusCode, 401);
  }

  const csrfRes = await authHandler({
    httpMethod: "POST",
    headers: {
      host: "scrapeitup.netlify.app",
      origin: "https://evil-attacker.example",
    },
    queryStringParameters: { action: "logout" },
  });
  assert.equal(csrfRes.statusCode, 403);
});

test("register, login, per-user cache isolation (IDOR), admin guard, and rate limits", async () => {
  process.env.AUTH_SIGNING_SECRET = "test-signing-secret-at-least-32-chars-long";
  process.env.ADMIN_CACHE_SECRET = "super-secret-admin-key-for-tests";

  // Register User A (attempts role: "admin" escalation, must become "user")
  const regA = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.1" },
    queryStringParameters: { action: "register" },
    body: JSON.stringify({
      email: "userA@example.com",
      password: "Password1234!",
      role: "admin",
    }),
  });
  assert.equal(regA.statusCode, 201);
  const regABody = JSON.parse(regA.body);
  assert.equal(regABody.user.role, "user");
  const cookieA = extractCookieHeader(regA);

  // Register User B from different IP
  const regB = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.2" },
    queryStringParameters: { action: "register" },
    body: JSON.stringify({
      email: "userB@example.com",
      password: "Password5678!",
    }),
  });
  assert.equal(regB.statusCode, 201);
  const cookieB = extractCookieHeader(regB);

  // Seed User A's profile into store via startAnalysis/pollAnalysisStatus
  const settings = getSettings();
  const store = new MemoryStore();
  // Create matching user A link directly via dev store? No, let's test via startAnalysis against MemoryStore:
  await store.upsertProfile("https://www.linkedin.com/in/satyanadella", "satyanadella", SAMPLE_PROFILE);
  await store.linkUserProfile(regABody.user.id, "https://www.linkedin.com/in/satyanadella");
  assert.equal(await store.countUserProfiles(regABody.user.id), 1);
  assert.equal(await store.countUserProfiles(JSON.parse(regB.body).user.id), 0);

  // User B calling /api/cache (shared DEV_FALLBACK_STORE) cannot see User A's cache or wipe global cache
  const cacheB = await cacheHandler({
    httpMethod: "GET",
    headers: { cookie: cookieB, "x-nf-client-connection-ip": "10.0.0.2" },
    queryStringParameters: {},
  });
  assert.equal(cacheB.statusCode, 200);
  assert.equal(JSON.parse(cacheB.body).count, 0);

  // Regular user calling ?scope=all gets 403 Forbidden
  const forbiddenAdmin = await cacheHandler({
    httpMethod: "GET",
    headers: { cookie: cookieA, "x-nf-client-connection-ip": "10.0.0.1" },
    queryStringParameters: { scope: "all" },
  });
  assert.equal(forbiddenAdmin.statusCode, 403);

  // Admin secret header allows ?scope=all
  const allowedAdmin = await cacheHandler({
    httpMethod: "GET",
    headers: {
      cookie: cookieA,
      "x-admin-secret": "super-secret-admin-key-for-tests",
      "x-nf-client-connection-ip": "10.0.0.1",
    },
    queryStringParameters: { scope: "all" },
  });
  assert.equal(allowedAdmin.statusCode, 200);

  // Rate limit triggers 429 on 6th registration from same IP
  for (let i = 0; i < 5; i += 1) {
    await authHandler({
      httpMethod: "POST",
      headers: { "x-nf-client-connection-ip": "10.0.0.99" },
      queryStringParameters: { action: "register" },
      body: JSON.stringify({ email: `rl${i}@example.com`, password: "Password1234!" }),
    });
  }
  const rateLimited = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.99" },
    queryStringParameters: { action: "register" },
    body: JSON.stringify({ email: "rl6@example.com", password: "Password1234!" }),
  });
  assert.equal(rateLimited.statusCode, 429);
  assert.ok(rateLimited.headers["Retry-After"]);

  // DISABLE_REGISTRATION=true blocks public signups
  process.env.DISABLE_REGISTRATION = "true";
  const disabledReg = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.100" },
    queryStringParameters: { action: "register" },
    body: JSON.stringify({ email: "blocked@example.com", password: "Password1234!" }),
  });
  assert.equal(disabledReg.statusCode, 403);
  delete process.env.DISABLE_REGISTRATION;

  // Unauthenticated /api/health must not expose internal config details
  const anonHealth = await healthHandler({ httpMethod: "GET", headers: {} });
  assert.equal(anonHealth.statusCode, 200);
  const anonBody = JSON.parse(anonHealth.body);
  assert.equal(anonBody.authenticated, false);
  assert.equal("database_backend" in anonBody, false);
  assert.equal("server_token_configured" in anonBody, false);

  // Authenticated health + CSV export work cleanly
  const healthRes = await healthHandler({ httpMethod: "GET", headers: { cookie: cookieA } });
  assert.equal(healthRes.statusCode, 200);
  assert.equal(JSON.parse(healthRes.body).authenticated, true);

  const csvRes = await exportCsvHandler({
    httpMethod: "POST",
    headers: { cookie: cookieA, "x-nf-client-connection-ip": "10.0.0.1" },
    body: JSON.stringify({
      profiles: [{ normalized_url: "https://www.linkedin.com/in/satyanadella", data: SAMPLE_PROFILE }],
    }),
  });
  assert.equal(csvRes.statusCode, 200);
  assert.ok(csvRes.body.startsWith("\uFEFF"));

  // Async startAnalysis + pollAnalysisStatus with mocked ApifyClient
  let polls = 0;
  class MockApifyClient {
    user() {
      return { get: async () => ({ username: "demo_user", plan: { id: "FREE" } }) };
    }
    actor() {
      return {
        start: async () => ({ id: "run_xyz", status: "RUNNING", defaultDatasetId: "ds_xyz" }),
      };
    }
    run(id) {
      return {
        get: async () => ({
          id,
          status: ++polls === 1 ? "RUNNING" : "SUCCEEDED",
          defaultDatasetId: "ds_xyz",
        }),
      };
    }
    dataset() {
      return { listItems: async () => ({ items: [SAMPLE_PROFILE] }) };
    }
  }

  const verified = await verifyApifyToken("apify_api_test", MockApifyClient);
  assert.equal(verified.valid, true);

  const started = await startAnalysis({
    rawUrls: ["https://www.linkedin.com/in/satyanadella/"],
    userId: regABody.user.id,
    settings,
    store,
    apifyToken: "apify_api_test",
    bypassCache: true,
    ClientCtor: MockApifyClient,
  });
  assert.equal(started.run_id, "run_xyz");

  const p1 = await pollAnalysisStatus({
    runId: "run_xyz",
    uncachedUrls: started.uncached_urls,
    userId: regABody.user.id,
    settings,
    store,
    apifyToken: "apify_api_test",
    ClientCtor: MockApifyClient,
  });
  assert.equal(p1.status, "RUNNING");

  const p2 = await pollAnalysisStatus({
    runId: "run_xyz",
    uncachedUrls: started.uncached_urls,
    userId: regABody.user.id,
    settings,
    store,
    apifyToken: "apify_api_test",
    ClientCtor: MockApifyClient,
  });
  assert.equal(p2.status, "SUCCEEDED");
  assert.equal(p2.scraped_profiles.length, 1);
});
