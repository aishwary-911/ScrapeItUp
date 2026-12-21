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
import {
  flattenProfile,
  profilesToCsvString,
  REPORT_HEADERS,
} from "../netlify/functions/lib/csv.mjs";
import { HttpError } from "../netlify/functions/lib/http.mjs";
import { normalizeLinkedinUrl, normalizeUrlList } from "../netlify/functions/lib/url.mjs";
import { profilesToXlsxBuffer } from "../netlify/functions/lib/xlsx.mjs";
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

test("exact 19-column CSV and formatted XLSX match required spreadsheet layout", () => {
  const sampleItems = [
    {
      normalized_url: "https://www.linkedin.com/in/katiedolaraolsen",
      fetched_at: "2023-12-01T20:11:01Z",
      data: {
        firstName: "Katie",
        lastName: "Olsen",
        fullName: "Katie Olsen",
        companyName: "nfi",
        profileUrl: "https://www.linkedin.com/in/katiedolaraolsen",
        headline: "Product Manager at NFI",
        industry: "Computer Software",
        location: "Greater Chicago Area",
        geoUrn: "urn:li:geo:103644278",
        currentCompany: { name: "nfi", employeeCountRange: "10001+" },
        positions: [
          {
            title: "Product Manager",
            companyName: "nfi",
            startDate: "2020-01",
            current: true,
          },
        ],
      },
    },
    {
      normalized_url: "https://www.linkedin.com/in/wolfe-styke",
      fetched_at: "2023-12-01T20:11:01Z",
      data: {
        firstName: "Wolfe",
        lastName: "Styke",
        fullName: "Wolfe Styke",
        companyName: "stitch fix",
        profileUrl: "https://www.linkedin.com/in/wolfe-styke",
        headline: "Data Scientist at Stitch Fix",
        industry: "Computer Software",
        location: "Berkeley, California, United States",
        currentCompany: { name: "stitch fix", employeeCountRange: "5001-10000" },
        positions: [
          {
            title: "Data Scientist",
            companyName: "stitch fix",
            startDate: "2022-02",
            current: true,
            employmentType: "Full-time",
            locationUrn: "urn:li:fs_geo:102277331",
          },
        ],
      },
    },
  ];

  const meta = {
    "https://www.linkedin.com/in/katiedolaraolsen": {
      email: "katie.olsen@nfiindustries.com",
      company: "NFI",
    },
    "https://www.linkedin.com/in/wolfe-styke": {
      email: "wolfe.styke@stitchfix.com",
      company: "Stitch Fix",
    },
  };

  const flat1 = flattenProfile(sampleItems[0].data, sampleItems[0].normalized_url, {
    sNo: 1,
    fetchedAt: sampleItems[0].fetched_at,
    meta: meta["https://www.linkedin.com/in/katiedolaraolsen"],
  });
  assert.deepEqual(Object.keys(flat1), REPORT_HEADERS);
  assert.equal(flat1["S.no"], "1");
  assert.equal(flat1["Email"], "katie.olsen@nfiindustries.com");
  assert.equal(flat1["Company"], "NFI");
  assert.equal(flat1["Status"], "Scrapped");
  assert.equal(flat1["Data Collection status"], "Done");
  assert.equal(flat1["Designation"], "Product Manager");
  assert.equal(flat1["Employees"], "10001 -");
  assert.equal(flat1["Experience"], "January 2020 - Present");
  assert.equal(flat1["Scrap Status"], "Uploaded company matches with scrapped company");
  assert.equal(flat1["Scrapped At"], "2023-12-01 20:11:01");
  assert.equal(
    flat1["Experience Location"],
    'https://www.linkedin.com/search/results/people/?geoUrn=["103644278"]'
  );

  const flat2 = flattenProfile(sampleItems[1].data, sampleItems[1].normalized_url, {
    sNo: 2,
    fetchedAt: sampleItems[1].fetched_at,
  });
  assert.equal(
    flat2["Experience Location"],
    'https://www.linkedin.com/search/results/people/?geoUrn=["102277331"]'
  );

  const dangerous = flattenProfile({ firstName: "=cmd|'/C calc'!A0" }, "", { sNo: 2 });
  assert.equal(dangerous["First Name"], "'=cmd|'/C calc'!A0");
  assert.equal(dangerous["Experience Location"], "");

  const csv = profilesToCsvString(sampleItems, meta);
  const lines = csv.split("\r\n");
  assert.equal(lines[0], REPORT_HEADERS.join(","));
  assert.equal(lines.length, 3);
  assert.ok(lines[1].includes('geoUrn=[""103644278""]'));
  assert.ok(lines[2].includes("5001 - 10000"));
  assert.ok(lines[2].includes("February 2022 - Present"));
  assert.ok(lines[2].includes("Full-time"));
  assert.ok(lines[2].includes('"Berkeley, California, United States"'));

  const xlsxBuf = profilesToXlsxBuffer(sampleItems, meta);
  assert.equal(xlsxBuf[0], 0x50); // P
  assert.equal(xlsxBuf[1], 0x4b); // K
  assert.equal(xlsxBuf[2], 0x03);
  assert.equal(xlsxBuf[3], 0x04);
  assert.ok(xlsxBuf.length > 1000);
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

  // Inside Netlify/AWS Lambda runtime without AUTH_SIGNING_SECRET, fail closed (no per-function random secret drift)
  const prevSecret = process.env.AUTH_SIGNING_SECRET;
  const prevLambda = process.env.AWS_LAMBDA_FUNCTION_NAME;
  const prevNetlify = process.env.NETLIFY;
  const prevNodeEnv = process.env.NODE_ENV;
  delete process.env.AUTH_SIGNING_SECRET;
  delete process.env.NETLIFY;
  delete process.env.NODE_ENV;
  process.env.AWS_LAMBDA_FUNCTION_NAME = "auth";
  try {
    const lambdaSettings = getSettings();
    assert.equal(lambdaSettings.isProd, true);
    assert.equal(lambdaSettings.authSigningSecret, "");
    assert.throws(
      () => signSessionToken({ id: "u1", email: "a@b.com", role: "user" }, lambdaSettings),
      (err) => err instanceof HttpError && err.statusCode === 503
    );
  } finally {
    if (prevSecret !== undefined) process.env.AUTH_SIGNING_SECRET = prevSecret;
    if (prevLambda === undefined) delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    else process.env.AWS_LAMBDA_FUNCTION_NAME = prevLambda;
    if (prevNetlify !== undefined) process.env.NETLIFY = prevNetlify;
    if (prevNodeEnv !== undefined) process.env.NODE_ENV = prevNodeEnv;
  }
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
  assert.ok(csvRes.body.includes(REPORT_HEADERS.join(",")));

  const xlsxRes = await exportCsvHandler({
    httpMethod: "POST",
    headers: { cookie: cookieA, "x-nf-client-connection-ip": "10.0.0.1" },
    body: JSON.stringify({
      format: "xlsx",
      profiles: [{ normalized_url: "https://www.linkedin.com/in/satyanadella", data: SAMPLE_PROFILE }],
    }),
  });
  assert.equal(xlsxRes.statusCode, 200);
  assert.equal(xlsxRes.isBase64Encoded, true);
  assert.equal(
    xlsxRes.headers["Content-Type"],
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  const decodedXlsx = Buffer.from(xlsxRes.body, "base64");
  assert.equal(decodedXlsx[0], 0x50);
  assert.equal(decodedXlsx[1], 0x4b);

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
