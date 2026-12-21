import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
  await assert.rejects(() => hashPassword("aaaaaaaaaaaa"), HttpError);
  await assert.rejects(() => hashPassword("alice1234567", "alice@example.com"), HttpError);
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

test("unauthenticated requests are rejected with 401, public register with 403, and CSRF with 403", async () => {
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

  // Public self-registration is blocked
  const publicReg = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.1" },
    queryStringParameters: { action: "register" },
    body: JSON.stringify({ email: "stranger@example.com", password: "Password1234!" }),
  });
  assert.equal(publicReg.statusCode, 403);

  const csrfRes = await authHandler({
    httpMethod: "POST",
    headers: {
      host: "scrapeitup.netlify.app",
      origin: "https://evil-attacker.example",
    },
    queryStringParameters: { action: "logout" },
  });
  assert.equal(csrfRes.statusCode, 403);

  const fetchSiteCsrf = await authHandler({
    httpMethod: "POST",
    headers: {
      host: "scrapeitup.netlify.app",
      "sec-fetch-site": "cross-site",
    },
    queryStringParameters: { action: "logout" },
  });
  assert.equal(fetchSiteCsrf.statusCode, 403);

  const protoRes = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.55" },
    queryStringParameters: { action: "login" },
    body: '{"email":"a@b.com","password":"Password123!","__proto__":{"role":"admin"}}',
  });
  assert.equal(protoRes.statusCode, 400);
});

test("admin-provisioned users, login, per-user cache isolation (IDOR), and rate limits", async () => {
  process.env.AUTH_SIGNING_SECRET = "test-signing-secret-at-least-32-chars-long";
  process.env.ADMIN_CACHE_SECRET = "super-secret-admin-key-for-tests";

  const regA = await authHandler({
    httpMethod: "POST",
    headers: {
      "x-admin-secret": "super-secret-admin-key-for-tests",
      "x-nf-client-connection-ip": "10.0.0.1",
    },
    queryStringParameters: { action: "register" },
    body: JSON.stringify({ email: "userA@example.com", password: "Password1234!" }),
  });
  assert.equal(regA.statusCode, 201);
  const regABody = JSON.parse(regA.body);

  const regB = await authHandler({
    httpMethod: "POST",
    headers: {
      "x-admin-secret": "super-secret-admin-key-for-tests",
      "x-nf-client-connection-ip": "10.0.0.2",
    },
    queryStringParameters: { action: "register" },
    body: JSON.stringify({ email: "userB@example.com", password: "Password5678!" }),
  });
  assert.equal(regB.statusCode, 201);
  const regBBody = JSON.parse(regB.body);

  const loginA = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.1" },
    queryStringParameters: { action: "login" },
    body: JSON.stringify({ email: "userA@example.com", password: "Password1234!" }),
  });
  assert.equal(loginA.statusCode, 200);
  const cookieA = extractCookieHeader(loginA);

  const loginB = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.2" },
    queryStringParameters: { action: "login" },
    body: JSON.stringify({ email: "userB@example.com", password: "Password5678!" }),
  });
  assert.equal(loginB.statusCode, 200);
  const cookieB = extractCookieHeader(loginB);

  const settings = getSettings();
  const store = new MemoryStore();
  await store.upsertProfile("https://www.linkedin.com/in/satyanadella", "satyanadella", SAMPLE_PROFILE);
  await store.linkUserProfile(regABody.user.id, "https://www.linkedin.com/in/satyanadella");
  assert.equal(await store.countUserProfiles(regABody.user.id), 1);
  assert.equal(await store.countUserProfiles(regBBody.user.id), 0);

  const cacheB = await cacheHandler({
    httpMethod: "GET",
    headers: { cookie: cookieB, "x-nf-client-connection-ip": "10.0.0.2" },
    queryStringParameters: {},
  });
  assert.equal(cacheB.statusCode, 200);
  assert.equal(JSON.parse(cacheB.body).count, 0);

  const forbiddenAdmin = await cacheHandler({
    httpMethod: "GET",
    headers: { cookie: cookieA, "x-nf-client-connection-ip": "10.0.0.1" },
    queryStringParameters: { scope: "all" },
  });
  assert.equal(forbiddenAdmin.statusCode, 403);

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

  // Per-account login brute-force lockout across rotating IPs
  for (let i = 0; i < 10; i += 1) {
    await authHandler({
      httpMethod: "POST",
      headers: { "x-nf-client-connection-ip": `10.1.0.${i + 1}` },
      queryStringParameters: { action: "login" },
      body: JSON.stringify({ email: "victim@example.com", password: "WrongPassword123!" }),
    });
  }
  const acctLocked = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.1.0.250" },
    queryStringParameters: { action: "login" },
    body: JSON.stringify({ email: "victim@example.com", password: "WrongPassword123!" }),
  });
  assert.equal(acctLocked.statusCode, 429);

  // Unauthenticated /api/health hides internal config
  const anonHealth = await healthHandler({ httpMethod: "GET", headers: {} });
  assert.equal(anonHealth.statusCode, 200);
  const anonBody = JSON.parse(anonHealth.body);
  assert.equal(anonBody.authenticated, false);
  assert.equal("server_token_configured" in anonBody, false);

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

  // Verify create-user CLI --sql generator
  const sqlOut = execFileSync("node", [
    "scripts/create-user.mjs",
    "invited@example.com",
    "StrongPass123!",
    "--sql",
  ], { encoding: "utf8" });
  assert.ok(sqlOut.includes("INSERT INTO users"));
  assert.ok(sqlOut.includes("invited@example.com"));
  assert.ok(sqlOut.includes("scrypt$16384$8$1$"));
});
