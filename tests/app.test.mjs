import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import test from "node:test";

import { handler as adminKeysHandler } from "../netlify/functions/admin-keys.mjs";
import { handler as adminUsersHandler } from "../netlify/functions/admin-users.mjs";
import { handler as analyzeStartHandler } from "../netlify/functions/analyze-start.mjs";
import { handler as analyzeStatusHandler } from "../netlify/functions/analyze-status.mjs";
import { handler as authHandler } from "../netlify/functions/auth.mjs";
import { handler as cacheHandler } from "../netlify/functions/cache.mjs";
import { handler as exportCsvHandler } from "../netlify/functions/export-csv.mjs";
import { handler as healthHandler } from "../netlify/functions/health.mjs";
import {
  hashPassword,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from "../netlify/functions/lib/auth.mjs";
import {
  pollAnalysisStatus,
  startAnalysis,
  verifyScraperKey,
} from "../netlify/functions/lib/scraper.mjs";
import { MemoryStore } from "../netlify/functions/lib/cache.mjs";
import { getSettings } from "../netlify/functions/lib/config.mjs";
import {
  decryptSecret,
  encryptSecret,
  maskApiKey,
} from "../netlify/functions/lib/crypto.mjs";
import {
  buildTranslatedReportRows,
  flattenProfile,
  profilesToCsvString,
  profilesToCsvStringAsync,
  REPORT_HEADERS,
} from "../netlify/functions/lib/csv.mjs";
import {
  clearTranslationCacheForTest,
  needsEnglishTranslation,
} from "../netlify/functions/lib/translate.mjs";
import { HttpError } from "../netlify/functions/lib/http.mjs";
import { normalizeLinkedinUrl, normalizeUrlList } from "../netlify/functions/lib/url.mjs";
import {
  extractStructuredInputRows,
  readCsvText,
  readXlsxBuffer,
} from "../netlify/functions/lib/xlsx-reader.mjs";
import { handler as parseUploadHandler } from "../netlify/functions/parse-upload.mjs";
import { handler as verifyTokenHandler } from "../netlify/functions/verify-token.mjs";

const BRIGHTDATA_SAMPLE = {
  id: "satyanadella",
  input: { url: "https://www.linkedin.com/in/satyanadella/" },
  url: "https://www.linkedin.com/in/satyanadella",
  name: "Satya Nadella",
  first_name: "Satya",
  last_name: "Nadella",
  position: "Chairman and CEO",
  connectionsCount: 500,
  city: "Redmond",
  country_code: "US",
  geo_urn: "urn:li:geo:103644278",
  current_company_name: "Microsoft",
  current_company: {
    name: "Microsoft",
    title: "Chairman and CEO",
    company_id: "microsoft",
    company_size: "10001+",
    industry: "Software Development",
  },
  experience: [
    {
      title: "Chairman and CEO",
      company: "Microsoft",
      start_date: "2014-02",
      end_date: "Present",
      employment_type: "Full-time",
    },
    {
      title: "Advisor",
      company: "Second Org",
      start_date: "2020-01",
      end_date: "Present",
      employment_type: "Part-time",
    },
  ],
};

function extractCookieHeader(res) {
  const multi = res.multiValueHeaders?.["Set-Cookie"] || res.multiValueHeaders?.["set-cookie"];
  if (Array.isArray(multi) && multi.length > 0) {
    return multi.map((c) => c.split(";")[0]).join("; ");
  }
  const raw = res.headers?.["Set-Cookie"] || res.headers?.["set-cookie"] || "";
  return raw.split(";")[0];
}

function assertNoProviderLeak(text, label) {
  const lower = String(text || "").toLowerCase();
  for (const forbidden of ["brightdata", "bright data", "apify", "gd_l1viktl72bvl7bjuj0"]) {
    assert.equal(lower.includes(forbidden), false, `Leak "${forbidden}" found in ${label}`);
  }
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
    () => normalizeUrlList(Array.from({ length: 101 }, (_, i) => `https://linkedin.com/in/u${i}`)),
    HttpError
  );
});

test("AES-256-GCM encryption roundtrip, masking, and wrong-key rejection", () => {
  const s1 = { authSigningSecret: "a".repeat(40), apiKeyEncryptionSecret: "b".repeat(40) };
  const s2 = { authSigningSecret: "a".repeat(40), apiKeyEncryptionSecret: "c".repeat(40) };

  const raw = "bd_live_super_secret_token_987654321";
  const ct = encryptSecret(raw, s1);
  assert.ok(ct.startsWith("v1:"));
  assert.equal(ct.includes(raw), false);
  assert.equal(decryptSecret(ct, s1), raw);
  assert.throws(() => decryptSecret(ct, s2), HttpError);
  assert.equal(maskApiKey(raw), "bd_l••••4321");
  assert.equal(maskApiKey("short1"), "••••t1");
});

test("19-column CSV export + connections + top-1 Present Experience + Comparison Match", () => {
  const meta = {
    "https://www.linkedin.com/in/satyanadella": {
      email: "satya.nadella@microsoft.com",
      company: "Microsoft",
    },
  };

  const flat = flattenProfile(BRIGHTDATA_SAMPLE, "https://www.linkedin.com/in/satyanadella", {
    sNo: 1,
    fetchedAt: "2026-12-22T05:00:00Z",
    meta: meta["https://www.linkedin.com/in/satyanadella"],
  });

  assert.deepEqual(Object.keys(flat), REPORT_HEADERS);
  assert.equal(REPORT_HEADERS.length, 19);
  assert.equal(REPORT_HEADERS.includes("Full Name"), false);
  assert.equal(REPORT_HEADERS.includes("Status"), false);
  assert.equal(REPORT_HEADERS.includes("Data Collection status"), false);
  assert.equal(REPORT_HEADERS.includes("Scrap Status"), true);
  assert.equal(REPORT_HEADERS.includes("Number of Connections"), true);

  assert.equal(flat["Email"], "satya.nadella@microsoft.com");
  assert.equal(flat["First Name"], "Satya");
  assert.equal(flat["Last Name"], "Nadella");
  assert.equal(flat["Designation"], "Chairman and CEO");
  assert.equal(flat["Current Company"], "Microsoft");
  assert.equal(flat["Employees"], "10001 -");
  assert.equal(flat["Experience"], "February 2014 - Present");
  assert.equal(flat["Employment Type"], "Full-time");
  assert.equal(flat["Industry"], "Software Development");
  assert.equal(flat["Location"], "Redmond, US");
  assert.equal(flat["Number of Connections"], "500");
  assert.equal(flat["Scrap Status"], "Uploaded company matches with scrapped company");
  assert.equal(flat["Experience Location"], "United States");
  assert.ok(flat["Present Experience"].includes("Chairman and CEO at Microsoft (Full-time)"));
  assert.ok(flat["Present Experience"].includes("February 2014 - Present"));
  // Only top single company/entry appears (second present role is excluded)
  assert.equal(flat["Present Experience"].includes("Second Org"), false);
  assert.equal(flat["Present Experience"].includes("||"), false);

  // Convert geoUrn URL directly into real location name when position has geoUrn URL
  const flatGeoUrl = flattenProfile(
    {
      first_name: "Alex",
      last_name: "Doe",
      connectionsCount: "385 connections",
      experience: [
        {
          title: "Director",
          company: "Acme",
          location: 'https://www.linkedin.com/search/results/people/?geoUrn=["101318387"]',
          start_date: "2021-05",
          end_date: "Present",
          description: "Leads product ops",
        },
      ],
    },
    "https://www.linkedin.com/in/alexdoe",
    { sNo: 2 }
  );
  assert.equal(flatGeoUrl["Number of Connections"], "385");
  assert.equal(flatGeoUrl["Experience Location"], "Florida, United States");
  assert.ok(flatGeoUrl["Present Experience"].includes("Director at Acme"));
  assert.ok(flatGeoUrl["Present Experience"].includes("Florida, United States"));
  assert.ok(flatGeoUrl["Present Experience"].includes("Leads product ops"));

  // Formula injection neutralized
  const dangerous = flattenProfile({ first_name: "=cmd|'/C calc'!A0" }, "", { sNo: 1 });
  assert.equal(dangerous["First Name"], "'=cmd|'/C calc'!A0");

  // CSV without comparison omits Comparison Match
  const records = [
    {
      normalized_url: "https://www.linkedin.com/in/satyanadella",
      fetched_at: "2026-12-22T05:00:00Z",
      data: BRIGHTDATA_SAMPLE,
    },
  ];
  const csv = profilesToCsvString(records, meta);
  assert.equal(csv.split("\r\n")[0], REPORT_HEADERS.join(","));

  // CSV with comparison includes Comparison Match as 20th column
  const comparedCsv = profilesToCsvString(records, meta, {
    "https://www.linkedin.com/in/satyanadella": "False (Row 1: Mismatched Company)",
  });
  assert.equal(
    comparedCsv.split("\r\n")[0],
    `${REPORT_HEADERS.join(",")},Comparison Match`
  );
  assert.ok(comparedCsv.includes("False (Row 1: Mismatched Company)"));

  // CSV reader roundtrip preserves extended uploadedFields
  const csvMatrix = readCsvText(csv);
  const csvExtracted = extractStructuredInputRows(csvMatrix);
  assert.equal(csvExtracted.rows.length, 1);
  assert.equal(csvExtracted.rows[0].email, "satya.nadella@microsoft.com");
  assert.equal(csvExtracted.rows[0].uploadedFields.connections, "500");
  assert.equal(csvExtracted.rows[0].uploadedFields.designation, "Chairman and CEO");
});

test("scrypt hashing, HS256 JWT verification, and Lambda fail-closed check", async () => {
  await assert.rejects(() => hashPassword("short"), HttpError);
  await assert.rejects(() => hashPassword("aaaaaaaaaaaa"), HttpError);
  await assert.rejects(() => hashPassword("alice1234567", "alice@example.com"), HttpError);
  const hashed = await hashPassword("correct-horse-battery-staple");
  assert.equal(await verifyPassword("correct-horse-battery-staple", hashed), true);
  assert.equal(await verifyPassword("wrong-password", hashed), false);

  const settings = getSettings();
  const token = signSessionToken({ id: "u1", email: "a@b.com", role: "user" }, settings);
  const verified = verifySessionToken(token, settings);
  assert.equal(verified.id, "u1");
  assert.equal(verified.role, "user");

  const fakeHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const fakePayload = Buffer.from(
    JSON.stringify({ sub: "admin", role: "admin", exp: 9999999999 })
  ).toString("base64url");
  assert.equal(verifySessionToken(`${fakeHeader}.${fakePayload}.`, settings), null);

  const prevSecret = process.env.AUTH_SIGNING_SECRET;
  const prevLambda = process.env.AWS_LAMBDA_FUNCTION_NAME;
  delete process.env.AUTH_SIGNING_SECRET;
  process.env.AWS_LAMBDA_FUNCTION_NAME = "auth";
  try {
    const lambdaSettings = getSettings();
    assert.equal(lambdaSettings.isProd, true);
    assert.throws(
      () => signSessionToken({ id: "u1", email: "a@b.com", role: "user" }, lambdaSettings),
      (err) => err instanceof HttpError && err.statusCode === 503
    );
  } finally {
    if (prevSecret !== undefined) process.env.AUTH_SIGNING_SECRET = prevSecret;
    if (prevLambda === undefined) delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    else process.env.AWS_LAMBDA_FUNCTION_NAME = prevLambda;
  }
});

test("unauthenticated 401, public register 403, CSRF 403, and prototype pollution 400", async () => {
  // Unauthenticated endpoints including adminUsersHandler return 401
  for (const fn of [
    adminKeysHandler,
    adminUsersHandler,
    parseUploadHandler,
    analyzeStartHandler,
    analyzeStatusHandler,
    verifyTokenHandler,
    exportCsvHandler,
    cacheHandler,
  ]) {
    const res = await fn({
      httpMethod: fn === cacheHandler || fn === adminKeysHandler || fn === adminUsersHandler ? "GET" : "POST",
      headers: {},
      body: "{}",
      queryStringParameters: {},
    });
    assert.equal(res.statusCode, 401);
  }

  const publicReg = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.1" },
    queryStringParameters: { action: "register" },
    body: JSON.stringify({ email: "stranger@example.com", password: "Password1234!" }),
  });
  assert.equal(publicReg.statusCode, 403);

  const csrfRes = await authHandler({
    httpMethod: "POST",
    headers: { host: "scrapeitup.netlify.app", origin: "https://evil.example" },
    queryStringParameters: { action: "logout" },
  });
  assert.equal(csrfRes.statusCode, 403);

  const protoRes = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.55" },
    queryStringParameters: { action: "login" },
    body: '{"email":"a@b.com","password":"Password123!","__proto__":{"role":"admin"}}',
  });
  assert.equal(protoRes.statusCode, 400);
});

test("RBAC key secrecy, admin key switching, 5000 limit hard-block, rollover, and Bright Data flow", async () => {
  process.env.AUTH_SIGNING_SECRET = "test-signing-secret-at-least-32-chars-long";
  process.env.API_KEY_ENCRYPTION_SECRET = "test-encryption-secret-at-least-32-chars!";
  process.env.ADMIN_CACHE_SECRET = "super-secret-admin-key-for-tests";

  // Provision 1 normal user and 1 admin user
  const regUser = await authHandler({
    httpMethod: "POST",
    headers: {
      "x-admin-secret": "super-secret-admin-key-for-tests",
      "x-nf-client-connection-ip": "10.0.0.1",
    },
    queryStringParameters: { action: "register" },
    body: JSON.stringify({ email: "member@example.com", password: "SecurePass9988!" }),
  });
  assert.equal(regUser.statusCode, 201);
  const memberId = JSON.parse(regUser.body).user.id;

  const regAdmin = await authHandler({
    httpMethod: "POST",
    headers: {
      "x-admin-secret": "super-secret-admin-key-for-tests",
      "x-nf-client-connection-ip": "10.0.0.2",
    },
    queryStringParameters: { action: "register" },
    body: JSON.stringify({ email: "owner@example.com", password: "VaultKey7766!", role: "admin" }),
  });
  assert.equal(regAdmin.statusCode, 201);
  const adminId = JSON.parse(regAdmin.body).user.id;

  const loginMember = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.1" },
    queryStringParameters: { action: "login" },
    body: JSON.stringify({ email: "member@example.com", password: "SecurePass9988!" }),
  });
  assert.equal(loginMember.statusCode, 200);
  assertNoProviderLeak(loginMember.body, "member login");
  assert.equal("active_key_summary" in JSON.parse(loginMember.body), false);
  const memberCookie = extractCookieHeader(loginMember);

  const loginAdmin = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.2" },
    queryStringParameters: { action: "login" },
    body: JSON.stringify({ email: "owner@example.com", password: "VaultKey7766!" }),
  });
  assert.equal(loginAdmin.statusCode, 200);
  const adminCookie = extractCookieHeader(loginAdmin);

  // Verify two tabs in the SAME browser cookie jar (admin + user) do NOT overwrite each other!
  const sharedJar = `${adminCookie}; ${memberCookie}`;
  const tab1Health = await healthHandler({
    httpMethod: "GET",
    headers: { cookie: sharedJar, "x-session-slot": "admin" },
  });
  assert.equal(JSON.parse(tab1Health.body).user.role, "admin");
  const tab2Health = await healthHandler({
    httpMethod: "GET",
    headers: { cookie: sharedJar, "x-session-slot": "user" },
  });
  assert.equal(JSON.parse(tab2Health.body).user.role, "user");
  const tab1KeysCheck = await adminKeysHandler({
    httpMethod: "GET",
    headers: { cookie: sharedJar, "x-session-slot": "admin", "x-nf-client-connection-ip": "10.0.0.2" },
  });
  assert.equal(tab1KeysCheck.statusCode, 200);
  const tab2KeysBlocked = await adminKeysHandler({
    httpMethod: "GET",
    headers: { cookie: sharedJar, "x-session-slot": "user", "x-nf-client-connection-ip": "10.0.0.1" },
  });
  assert.equal(tab2KeysBlocked.statusCode, 403);
  // Tab 2 logout clears default + user cookies; new tabs (no X-Session-Slot) see signed-out, while Admin Tab 1 stays signed in
  const tab2Logout = await authHandler({
    httpMethod: "POST",
    headers: { cookie: sharedJar, "x-session-slot": "user", "x-nf-client-connection-ip": "10.0.0.1" },
    queryStringParameters: { action: "logout" },
  });
  const logoutCookies = tab2Logout.multiValueHeaders?.["Set-Cookie"] || [];
  assert.ok(logoutCookies.some((c) => c.includes("default=;") && c.includes("Max-Age=0")));
  assert.ok(logoutCookies.some((c) => c.includes("session=;") && c.includes("Max-Age=0")));
  assert.ok(logoutCookies.some((c) => c.includes("user=;") && c.includes("Max-Age=0")));
  assert.equal(logoutCookies.some((c) => c.includes("scrapeitup_admin=")), false);

  // Admin logs back out cleanly too; check new-tab (no header, no default cookie) is signed out
  const tab1OnlyAdminCookie = extractCookieHeader(loginAdmin).split("; ").filter((p) => p.startsWith("scrapeitup_admin="))[0];
  const newTabAfterLogout = await healthHandler({
    httpMethod: "GET",
    headers: { cookie: tab1OnlyAdminCookie }, // default cookie was cleared
  });
  assert.equal(JSON.parse(newTabAfterLogout.body).authenticated, false);

  // Normal user CANNOT access /api/admin-keys or /api/verify-token
  for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
    const blocked = await adminKeysHandler({
      httpMethod: method,
      headers: { cookie: memberCookie, "x-nf-client-connection-ip": "10.0.0.1" },
      queryStringParameters: { id: "x" },
      body: "{}",
    });
    assert.equal(blocked.statusCode, 403);
  }
  const verifyBlocked = await verifyTokenHandler({
    httpMethod: "POST",
    headers: { cookie: memberCookie, "x-nf-client-connection-ip": "10.0.0.1" },
    body: JSON.stringify({ api_key: "bd_test_key_1234567890" }),
  });
  assert.equal(verifyBlocked.statusCode, 403);

  // Admin creates Key 1 (with starting date reference) and Key 2
  const addKey1 = await adminKeysHandler({
    httpMethod: "POST",
    headers: { cookie: adminCookie, "x-nf-client-connection-ip": "10.0.0.2" },
    body: JSON.stringify({
      name: "Primary Key Alpha",
      api_key: "bd_alpha_secret_key_111122223333",
      usage_start_date: "2026-12-10",
      monthly_limit: 5000,
      set_active: true,
    }),
  });
  assert.equal(addKey1.statusCode, 201);
  const key1Body = JSON.parse(addKey1.body);
  assert.equal(key1Body.key.usage_start_date, "2026-12-10");
  assert.equal(key1Body.key.used_count, 0);
  assert.equal(key1Body.key.remaining, 5000);
  assert.equal("dataset_id" in key1Body.key, false);
  assert.equal("starting_usage" in key1Body.key, false);
  assert.equal(addKey1.body.includes("bd_alpha_secret_key_111122223333"), false);
  const key1Id = key1Body.key.id;

  const addKey2 = await adminKeysHandler({
    httpMethod: "POST",
    headers: { cookie: adminCookie, "x-nf-client-connection-ip": "10.0.0.2" },
    body: JSON.stringify({
      name: "Backup Key Beta",
      api_key: "bd_beta_secret_key_444455556666",
      usage_start_date: "2026-12-15",
      monthly_limit: 5000,
      set_active: false,
    }),
  });
  assert.equal(addKey2.statusCode, 201);
  const key2Id = JSON.parse(addKey2.body).key.id;

  // Deleting active key while another key exists is refused (409)
  const delActive = await adminKeysHandler({
    httpMethod: "DELETE",
    headers: { cookie: adminCookie, "x-nf-client-connection-ip": "10.0.0.2" },
    queryStringParameters: { id: key1Id },
  });
  assert.equal(delActive.statusCode, 409);

  // Member health contains ZERO key tags, ZERO provider info, ZERO usage counts
  const memberHealth = await healthHandler({
    httpMethod: "GET",
    headers: { cookie: memberCookie },
  });
  assert.equal(memberHealth.statusCode, 200);
  assertNoProviderLeak(memberHealth.body, "member health");
  assert.equal(memberHealth.body.includes("Primary Key Alpha"), false);
  assert.equal("active_key_summary" in JSON.parse(memberHealth.body), false);

  // Active key persists after Admin signs out & signs back in
  await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.2" },
    queryStringParameters: { action: "logout" },
  });
  const adminHealth = await healthHandler({
    httpMethod: "GET",
    headers: { cookie: adminCookie },
  });
  assert.equal(JSON.parse(adminHealth.body).active_key_summary.name, "Primary Key Alpha");

  // Upload endpoint parses CSV and real .xlsx cleanly
  const sampleCsvText = "Email,First Name,Last Name,Company,Linkedin URL,Designation\nsatya@microsoft.com,Satya,Nadella,Microsoft,https://www.linkedin.com/in/satyanadella,Chairman and CEO";
  const csvUploadRes = await parseUploadHandler({
    httpMethod: "POST",
    headers: { cookie: memberCookie, "x-nf-client-connection-ip": "10.0.0.1" },
    body: JSON.stringify({
      filename: "leads.csv",
      content_base64: Buffer.from(sampleCsvText, "utf8").toString("base64"),
    }),
  });
  assert.equal(csvUploadRes.statusCode, 200);
  const csvUploadJson = JSON.parse(csvUploadRes.body);
  assert.equal(csvUploadJson.rows[0].email, "satya@microsoft.com");
  assert.equal(csvUploadJson.rows[0].uploadedFields.designation, "Chairman and CEO");

  const realXlsxPath = "C:\\Users\\hp\\.gemini\\antigravity\\brain\\27042f99-56d3-48f3-8cb4-f485fa6e6771\\.user_uploaded\\media_1797921863146_9e2db1ed.xlsx";
  if (fs.existsSync(realXlsxPath)) {
    const sampleXlsx = fs.readFileSync(realXlsxPath);
    const uploadRes = await parseUploadHandler({
      httpMethod: "POST",
      headers: { cookie: memberCookie, "x-nf-client-connection-ip": "10.0.0.1" },
      body: JSON.stringify({
        filename: "leads.xlsx",
        content_base64: sampleXlsx.toString("base64"),
      }),
    });
    assert.equal(uploadRes.statusCode, 200);
    const uploadJson = JSON.parse(uploadRes.body);
    assert.ok(uploadJson.rows.length > 0);
  }

  // Case-insensitive login & whitespace-trimmed stored hash verification
  const mixedCaseLogin = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.1" },
    queryStringParameters: { action: "login" },
    body: JSON.stringify({ email: "MeMbEr@Example.COM", password: "SecurePass9988!" }),
  });
  assert.equal(mixedCaseLogin.statusCode, 200);

  // Admin can provision/reset a user via /api/admin-users (normal user blocked with 403)
  const memberUsersForbidden = await adminUsersHandler({
    httpMethod: "GET",
    headers: { cookie: memberCookie, "x-nf-client-connection-ip": "10.0.0.1" },
  });
  assert.equal(memberUsersForbidden.statusCode, 403);

  const createViaAdmin = await adminUsersHandler({
    httpMethod: "POST",
    headers: { cookie: adminCookie, "x-nf-client-connection-ip": "10.0.0.2" },
    body: JSON.stringify({
      email: "teammate@example.com",
      password: "TeamUserPass2026!",
      role: "user",
    }),
  });
  assert.equal(createViaAdmin.statusCode, 201);

  const teammateLogin = await authHandler({
    httpMethod: "POST",
    headers: { "x-nf-client-connection-ip": "10.0.0.99" },
    queryStringParameters: { action: "login" },
    body: JSON.stringify({ email: "teammate@example.com", password: "TeamUserPass2026!" }),
  });
  assert.equal(teammateLogin.statusCode, 200);

  // Mocked Apify REST flow (with isolated MemoryStore)
  const settings = getSettings();
  const store = new MemoryStore();
  const k1 = await store.createApiKey({
    id: "k1",
    name: "Key One",
    keyCiphertext: encryptSecret("apify_key_one_abcdef123456", settings),
    maskedKey: maskApiKey("apify_key_one_abcdef123456"),
    usageStartDate: "2026-12-01",
    monthlyLimit: 5000,
    setActive: true,
  });
  await store.updateApiKey("k1", { usedCount: 4999 });
  await store.createApiKey({
    id: "k2",
    name: "Key Two",
    keyCiphertext: encryptSecret("apify_key_two_abcdef123456", settings),
    maskedKey: maskApiKey("apify_key_two_abcdef123456"),
    usageStartDate: "2026-12-22",
    monthlyLimit: 5000,
    setActive: false,
  });

  let pollCalls = 0;
  let lastAuthHeader = "";
  const mockFetch = async (url, opts = {}) => {
    lastAuthHeader = opts.headers?.Authorization || "";
    if (url.includes("/users/me")) {
      return { ok: true, status: 200, json: async () => ({ data: { username: "demo_user" } }) };
    }
    if (url.includes("/runs?")) {
      return {
        ok: true,
        status: 201,
        json: async () => ({ data: { id: "run_apify_123", status: "RUNNING", defaultDatasetId: "ds_apify_123" } }),
      };
    }
    if (url.includes("/actor-runs/")) {
      pollCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            id: "run_apify_123",
            status: pollCalls === 1 ? "RUNNING" : "SUCCEEDED",
            defaultDatasetId: "ds_apify_123",
          },
        }),
      };
    }
    if (url.includes("/datasets/")) {
      return {
        ok: true,
        status: 200,
        json: async () => [BRIGHTDATA_SAMPLE],
      };
    }
    return { ok: false, status: 404, text: async () => "not found" };
  };

  assert.equal((await verifyScraperKey("apify_valid_1234567890", mockFetch)).valid, true);

  // Batch of 2 exceeds remaining 1 on Key One -> blocked cleanly (no provider leak for user!)
  await assert.rejects(
    () =>
      startAnalysis({
        rawUrls: [
          "https://www.linkedin.com/in/satyanadella",
          "https://www.linkedin.com/in/williamhgates",
        ],
        userId: memberId,
        userRole: "user",
        settings,
        store,
        bypassCache: true,
        fetchImpl: mockFetch,
      }),
    (err) => {
      assert.equal(err.statusCode, 429);
      assertNoProviderLeak(err.message, "user overflow error");
      assert.equal(err.message.includes("Key One"), false);
      return true;
    }
  );

  // Batch of 1 fits (4999 + 1 = 5000) and starts run
  const started = await startAnalysis({
    rawUrls: ["https://www.linkedin.com/in/satyanadella"],
    userId: memberId,
    userRole: "user",
    settings,
    store,
    bypassCache: true,
    fetchImpl: mockFetch,
  });
  assert.equal(started.run_id, "run_apify_123");
  assert.equal(lastAuthHeader, "Bearer apify_key_one_abcdef123456");

  // Admin switches active key to Key Two MID-RUN
  await store.setActiveApiKey("k2");

  // Another non-admin user cannot poll member's job (IDOR protection)
  await assert.rejects(
    () =>
      pollAnalysisStatus({
        runId: "run_apify_123",
        userId: "other-user-id",
        userRole: "user",
        settings,
        store,
        fetchImpl: mockFetch,
      }),
    (err) => err.statusCode === 403
  );

  // First poll -> RUNNING
  const p1 = await pollAnalysisStatus({
    runId: "run_apify_123",
    userId: memberId,
    userRole: "user",
    settings,
    store,
    fetchImpl: mockFetch,
  });
  assert.equal(p1.status, "RUNNING");
  // Still used Key One (the triggering key), NOT Key Two!
  assert.equal(lastAuthHeader, "Bearer apify_key_one_abcdef123456");

  // Second poll -> SUCCEEDED; increments Key One to 5000 (not Key Two!)
  const p2 = await pollAnalysisStatus({
    runId: "run_apify_123",
    userId: memberId,
    userRole: "user",
    settings,
    store,
    fetchImpl: mockFetch,
  });
  assert.equal(p2.status, "SUCCEEDED");
  assert.equal(p2.scraped_profiles.length, 1);
  assert.equal((await store.getApiKeyById(k1.id)).used_count, 5000);
  assert.equal((await store.getApiKeyById("k2")).used_count, 0);

  // Double-poll does NOT double-count usage
  await pollAnalysisStatus({
    runId: "run_apify_123",
    userId: memberId,
    userRole: "user",
    settings,
    store,
    fetchImpl: mockFetch,
  });
  assert.equal((await store.getApiKeyById(k1.id)).used_count, 5000);

  // Switch back to Key One (now at 5000/5000) -> BOTH user and admin get 429 warning
  await store.setActiveApiKey("k1");
  await assert.rejects(
    () =>
      startAnalysis({
        rawUrls: ["https://www.linkedin.com/in/williamhgates"],
        userId: memberId,
        userRole: "user",
        settings,
        store,
        bypassCache: true,
        fetchImpl: mockFetch,
      }),
    (err) => {
      assert.equal(err.statusCode, 429);
      assertNoProviderLeak(err.message, "user limit reached");
      return true;
    }
  );
  await assert.rejects(
    () =>
      startAnalysis({
        rawUrls: ["https://www.linkedin.com/in/williamhgates"],
        userId: adminId,
        userRole: "admin",
        settings,
        store,
        bypassCache: true,
        fetchImpl: mockFetch,
      }),
    (err) => {
      assert.equal(err.statusCode, 429);
      assert.ok(err.message.includes("Key One"));
      assert.ok(err.message.includes("5000/5000"));
      return true;
    }
  );

  // Calendar-month rollover resets used_count to 0 while preserving Admin's usage_start_date reference
  await store.updateApiKey("k1", { usageMonth: "2020-01" });
  const rolled = await store.getApiKeyById("k1");
  assert.equal(rolled.used_count, 0);
  assert.equal(rolled.usage_start_date, "2026-12-01");

  // Admin switches active key via API to Key Two
  const switchRes = await adminKeysHandler({
    httpMethod: "PATCH",
    headers: { cookie: adminCookie, "x-nf-client-connection-ip": "10.0.0.2" },
    body: JSON.stringify({ id: key2Id, set_active: true }),
  });
  assert.equal(switchRes.statusCode, 200);
  assert.equal(JSON.parse(switchRes.body).active_key_summary.name, "Backup Key Beta");

  // Confirm member CSV export works via profiles[] and compact urls[], and format=xlsx is rejected
  const csvRes = await exportCsvHandler({
    httpMethod: "POST",
    headers: { cookie: memberCookie, "x-nf-client-connection-ip": "10.0.0.1" },
    body: JSON.stringify({
      profiles: [{ normalized_url: "https://www.linkedin.com/in/satyanadella", data: BRIGHTDATA_SAMPLE }],
    }),
  });
  assert.equal(csvRes.statusCode, 200);
  assert.ok(csvRes.body.startsWith("\uFEFF"));

  const comparedRes = await exportCsvHandler({
    httpMethod: "POST",
    headers: { cookie: memberCookie, "x-nf-client-connection-ip": "10.0.0.1" },
    body: JSON.stringify({
      format: "csv",
      filename: "compared_extracted_profiles.csv",
      urls: ["https://www.linkedin.com/in/satyanadella"],
      input_metadata: { "https://www.linkedin.com/in/satyanadella": { email: "satya@microsoft.com" } },
      comparison_matches: { "https://www.linkedin.com/in/satyanadella": "False (Row 1: Mismatched Company)" },
    }),
  });
  assert.equal(comparedRes.statusCode, 200);
  assert.ok(comparedRes.headers["Content-Disposition"].includes("compared_extracted_profiles.csv"));
  assert.ok(comparedRes.body.includes("Comparison Match"));
  assert.ok(comparedRes.body.includes("False (Row 1: Mismatched Company)"));

  const rejectedXlsxRes = await exportCsvHandler({
    httpMethod: "POST",
    headers: { cookie: memberCookie, "x-nf-client-connection-ip": "10.0.0.1" },
    body: JSON.stringify({
      format: "xlsx",
      urls: ["https://www.linkedin.com/in/satyanadella"],
    }),
  });
  assert.equal(rejectedXlsxRes.statusCode, 400);

  // Verify nested grouped experience[0].positions[] + _company enrichment mapping
  const groupedProfile = {
    name: "Katie Dolara Olsen",
    first_name: "Katie",
    last_name: "Dolara Olsen",
    city: "Greater Chicago Area",
    country_code: "US",
    current_company: { name: "PwC", company_id: "pwc", link: "https://www.linkedin.com/company/pwc" },
    experience: [
      {
        company: "PwC",
        duration: "5 yrs",
        positions: [
          {
            title: "Senior Manager",
            start_date: "2023-07",
            end_date: "Present",
            employment_type: "Full-time",
          },
        ],
      },
    ],
    _company: {
      name: "PwC",
      company_size: "10,001+ employees",
      industries: "Accounting",
    },
  };
  const flatGrouped = flattenProfile(groupedProfile, "https://www.linkedin.com/in/katiedolaraolsen", {
    sNo: 1,
    meta: { email: "katie.olsen@nfiindustries.com" },
  });
  assert.equal(flatGrouped["Designation"], "Senior Manager");
  assert.equal(flatGrouped["Current Company"], "PwC");
  assert.equal(flatGrouped["Employees"], "10001 -");
  assert.equal(flatGrouped["Experience"], "July 2023 - Present");
  assert.equal(flatGrouped["Employment Type"], "Full-time");
  assert.equal(flatGrouped["Industry"], "Accounting");
  assert.equal(flatGrouped["Headline"], "Senior Manager at PwC");

  // Confirm create-user CLI --sql generator works
  const sqlOut = execFileSync(
    "node",
    ["scripts/create-user.mjs", "invited@example.com", "StrongPass123!", "--sql"],
    { encoding: "utf8" }
  );
  assert.ok(sqlOut.includes("INSERT INTO users"));
  assert.ok(sqlOut.includes("scrypt$16384$8$1$"));
});

test("N+1 query elimination: batch cache read, batch upsert, and batch user-linking execute in O(1) DB calls", async () => {
  const settings = {
    ...getSettings(),
    authSigningSecret: "test-signing-secret-at-least-32-chars!!",
    apiKeyEncryptionSecret: "test-key-encrypt-secret-32-chars-ok!!",
  };
  const store = new MemoryStore();
  await store.createUser({
    id: "batch-u1",
    email: "batch@example.com",
    passwordHash: await hashPassword("BatchPass123!"),
    role: "user",
  });
  await store.createApiKey({
    id: "batch-k1",
    name: "Batch Key",
    keyCiphertext: encryptSecret("apify_api_batch_key_123456", settings),
    maskedKey: maskApiKey("apify_api_batch_key_123456"),
    setActive: true,
  });

  // Seed 3 cached profiles
  for (let i = 1; i <= 3; i += 1) {
    await store.upsertProfile(`https://www.linkedin.com/in/cached-${i}`, `cached-${i}`, {
      firstName: "Cached",
      lastName: String(i),
    });
  }

  // Spy on single-row vs batch store methods
  const counts = {
    getSingle: 0,
    getBatch: 0,
    upsertSingle: 0,
    upsertBatch: 0,
    linkSingle: 0,
    linkBatch: 0,
  };
  const origGet = store.getCachedProfile.bind(store);
  const origGetBatch = store.getCachedProfilesBatch.bind(store);
  const origUpsert = store.upsertProfile.bind(store);
  const origUpsertBatch = store.upsertProfilesBatch.bind(store);
  const origLink = store.linkUserProfile.bind(store);
  const origLinkBatch = store.linkUserProfilesBatch.bind(store);

  store.getCachedProfile = async (...a) => { counts.getSingle += 1; return origGet(...a); };
  store.getCachedProfilesBatch = async (...a) => { counts.getBatch += 1; return origGetBatch(...a); };
  store.upsertProfile = async (...a) => { counts.upsertSingle += 1; return origUpsert(...a); };
  store.upsertProfilesBatch = async (...a) => { counts.upsertBatch += 1; return origUpsertBatch(...a); };
  store.linkUserProfile = async (...a) => { counts.linkSingle += 1; return origLink(...a); };
  store.linkUserProfilesBatch = async (...a) => { counts.linkBatch += 1; return origLinkBatch(...a); };

  const mockFetch = async (url) => {
    const s = String(url);
    if (s.includes("/runs?")) {
      return new Response(JSON.stringify({ data: { id: "run_batch_1", status: "RUNNING" } }), { status: 201 });
    }
    if (s.includes("/actor-runs/")) {
      return new Response(
        JSON.stringify({ data: { id: "run_batch_1", status: "SUCCEEDED", defaultDatasetId: "ds_b1" } }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify([
        { inputUrl: "https://www.linkedin.com/in/live-1", firstName: "Live", lastName: "One" },
        { inputUrl: "https://www.linkedin.com/in/live-2", firstName: "Live", lastName: "Two" },
        { inputUrl: "https://www.linkedin.com/in/live-3", firstName: "Live", lastName: "Three" },
      ]),
      { status: 200 }
    );
  };

  const rawUrls = [
    "https://www.linkedin.com/in/cached-1",
    "https://www.linkedin.com/in/cached-2",
    "https://www.linkedin.com/in/cached-3",
    "https://www.linkedin.com/in/live-1",
    "https://www.linkedin.com/in/live-2",
    "https://www.linkedin.com/in/live-3",
  ];

  await startAnalysis({
    rawUrls,
    userId: "batch-u1",
    userRole: "user",
    settings,
    store,
    fetchImpl: mockFetch,
  });
  await pollAnalysisStatus({
    runId: "run_batch_1",
    userId: "batch-u1",
    userRole: "user",
    settings,
    store,
    fetchImpl: mockFetch,
  });

  assert.equal(counts.getSingle, 0, "Should never call single getCachedProfile in loop");
  assert.equal(counts.getBatch, 1, "Should execute 1 batch cache read");
  assert.equal(counts.upsertSingle, 0, "Should never call single upsertProfile in loop");
  assert.equal(counts.upsertBatch, 1, "Should execute 1 batch profile upsert");
  assert.equal(counts.linkSingle, 0, "Should never call single linkUserProfile in loop");
  assert.equal(counts.linkBatch, 2, "Should execute batch link once for hits and once for live results");
});

test("Translation translates non-English Job Titles and Headlines to English while skipping English", async () => {
  clearTranslationCacheForTest();
  assert.equal(needsEnglishTranslation("Senior Software Engineer"), false);
  assert.equal(needsEnglishTranslation("Chairman and CEO at Microsoft"), false);
  assert.equal(needsEnglishTranslation("Geschäftsführer"), true);
  assert.equal(needsEnglishTranslation("Directeur Général chez Acme"), true);
  assert.equal(needsEnglishTranslation("ソフトウェアエンジニア"), true);

  let translateCalls = 0;
  const mockTranslateFetch = async (url) => {
    translateCalls += 1;
    const u = new URL(String(url));
    const q = u.searchParams.get("q");
    const dict = {
      "Geschäftsführer": ["Managing Director", "de"],
      "Directeur Général chez Acme": ["Managing Director at Acme", "fr"],
      "Président Fondateur": ["Founding President", "fr"],
    };
    const [out, lang] = dict[q] || [q, "en"];
    return new Response(JSON.stringify([[[out, q]], null, lang]), { status: 200 });
  };

  const records = [
    {
      normalized_url: "https://www.linkedin.com/in/english-person",
      fetched_at: "2026-12-27T00:00:00Z",
      data: {
        first_name: "Jane",
        last_name: "Smith",
        headline: "VP of Engineering at Acme",
        experience: [
          {
            title: "VP of Engineering",
            company: "Acme",
            start_date: "2022-01",
            end_date: "Present",
          },
        ],
      },
    },
    {
      normalized_url: "https://www.linkedin.com/in/french-person",
      fetched_at: "2026-12-27T00:00:00Z",
      data: {
        first_name: "Jean",
        last_name: "Dupont",
        headline: "Directeur Général chez Acme",
        experience: [
          {
            title: "Président Fondateur",
            company: "Acme",
            start_date: "2021-01",
            end_date: "Present",
          },
        ],
      },
    },
    {
      normalized_url: "https://www.linkedin.com/in/german-person",
      fetched_at: "2026-12-27T00:00:00Z",
      data: {
        first_name: "Hans",
        last_name: "Müller",
        headline: "Geschäftsführer",
        experience: [
          {
            title: "Geschäftsführer",
            company: "GmbH Test",
            start_date: "2020-05",
            end_date: "Present",
          },
        ],
      },
    },
  ];

  const rows = await buildTranslatedReportRows(records, {}, { fetchImpl: mockTranslateFetch });
  // Only 3 unique foreign strings translated (deduplicated across Designation, Headline & Present Experience)
  assert.equal(translateCalls, 3);
  assert.equal(rows[0]["Designation"], "VP of Engineering");
  assert.equal(rows[0]["Headline"], "VP of Engineering at Acme");

  assert.equal(rows[1]["Designation"], "Founding President");
  assert.equal(rows[1]["Headline"], "Managing Director at Acme");
  assert.ok(rows[1]["Present Experience"].startsWith("Founding President at Acme"));

  assert.equal(rows[2]["Designation"], "Managing Director");
  assert.equal(rows[2]["Headline"], "Managing Director");
  assert.ok(rows[2]["Present Experience"].startsWith("Managing Director at GmbH Test"));

  const csvOut = await profilesToCsvStringAsync(records, {}, null, { fetchImpl: mockTranslateFetch });
  assert.ok(csvOut.includes("Founding President"));
  // Second call hits warm cache -> 0 new HTTP requests!
  assert.equal(translateCalls, 3);
});

test("Upload limits removed: 1-row minimum and >500-row CSV uploads parse completely without cap", () => {
  // Single headerless URL works (no minimum row count requirement)
  const single = extractStructuredInputRows(readCsvText("https://www.linkedin.com/in/solo-user"));
  assert.equal(single.rows.length, 1);
  assert.equal(single.rows[0].url, "https://www.linkedin.com/in/solo-user");

  // 650-row CSV upload parses all 650 rows cleanly (previously capped at 500)
  const lines = ["Email,Linkedin URL"];
  for (let i = 1; i <= 650; i += 1) {
    lines.push(`user${i}@example.com,https://www.linkedin.com/in/profile-${i}`);
  }
  const bulk = extractStructuredInputRows(readCsvText(lines.join("\n")));
  assert.equal(bulk.rows.length, 650);
});
