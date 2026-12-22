/**
 * Exact 20-column structured spreadsheet formatter for ScrapeItUp CSV & Excel exports.
 * Columns A..T match the required report layout identically every time.
 * Supports Bright Data LinkedIn People Profiles v3 payloads (plus legacy variants).
 */

export const REPORT_HEADERS = [
  "S.no",
  "Email",
  "First Name",
  "Last Name",
  "Company",
  "Linkedin URL",
  "Status",
  "Data Collection status",
  "Full Name",
  "Designation",
  "Current Company",
  "Employees",
  "Experience",
  "Employment Type",
  "Industry",
  "Location",
  "Scrap Status",
  "Scrapped At",
  "Headline",
  "Experience Location",
];

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const SHORT_MONTHS = new Map([
  ["jan", "January"],
  ["january", "January"],
  ["feb", "February"],
  ["february", "February"],
  ["mar", "March"],
  ["march", "March"],
  ["apr", "April"],
  ["april", "April"],
  ["may", "May"],
  ["jun", "June"],
  ["june", "June"],
  ["jul", "July"],
  ["july", "July"],
  ["aug", "August"],
  ["august", "August"],
  ["sep", "September"],
  ["sept", "September"],
  ["september", "September"],
  ["oct", "October"],
  ["october", "October"],
  ["nov", "November"],
  ["november", "November"],
  ["dec", "December"],
  ["december", "December"],
]);

function firstPresent(obj, ...keys) {
  if (!obj || typeof obj !== "object") return "";
  for (const key of keys) {
    const val = obj[key];
    if (val !== undefined && val !== null && val !== "") {
      return val;
    }
  }
  return "";
}

function asCleanText(val) {
  if (val === undefined || val === null) return "";
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) {
    const first = val.find((x) => x !== undefined && x !== null && x !== "");
    return first ? asCleanText(first) : "";
  }
  if (typeof val === "object") {
    return asCleanText(
      firstPresent(
        val,
        "email",
        "address",
        "name",
        "value",
        "text",
        "companyName",
        "company_name",
        "job_title",
        "jobTitle",
        "title",
        "position",
        "role",
        "subtitle"
      )
    );
  }
  return String(val).trim();
}

export function sanitizeCsvCell(value) {
  const str = String(value ?? "");
  if (!str) return "";
  if (str === "---") return str;
  if (["=", "+", "@", "\t", "\r"].includes(str[0])) {
    return `'${str}`;
  }
  if (str[0] === "-" && Number.isNaN(Number(str))) {
    return `'${str}`;
  }
  return str;
}

function escapeCsvField(value) {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

function formatDatePart(raw) {
  if (!raw && raw !== 0) return "";
  if (typeof raw === "object") {
    const y = raw.year ? String(raw.year).trim() : "";
    const mNum = Number.parseInt(raw.month, 10);
    if (Number.isFinite(mNum) && mNum >= 1 && mNum <= 12 && y) {
      return `${MONTHS[mNum - 1]} ${y}`;
    }
    return y;
  }

  const str = String(raw).trim();
  if (!str) return "";
  if (/^present$|^current$/i.test(str)) return "Present";

  // YYYY-MM or YYYY-M
  const ym = /^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?$/.exec(str);
  if (ym) {
    const mIdx = Number.parseInt(ym[2], 10) - 1;
    if (mIdx >= 0 && mIdx < 12) return `${MONTHS[mIdx]} ${ym[1]}`;
    return ym[1];
  }

  // "Feb 2022" or "February 2022"
  const my = /^([A-Za-z]+)\s+(\d{4})$/.exec(str);
  if (my) {
    const full = SHORT_MONTHS.get(my[1].toLowerCase());
    if (full) return `${full} ${my[2]}`;
  }

  return str;
}

function formatExperience(currentPos, item) {
  const startRaw =
    firstPresent(
      currentPos,
      "start_date",
      "startDate",
      "startedOn",
      "start",
      "from",
      "timePeriodStart"
    ) || firstPresent(currentPos?.timePeriod, "startDate");

  const endRaw =
    firstPresent(
      currentPos,
      "end_date",
      "endDate",
      "endedOn",
      "end",
      "to",
      "timePeriodEnd"
    ) || firstPresent(currentPos?.timePeriod, "endDate");

  const start = formatDatePart(startRaw);
  const end =
    formatDatePart(endRaw) ||
    (currentPos?.current || currentPos?.isCurrent ? "Present" : "");

  if (start && end) return `${start} - ${end}`;
  if (start) return `${start} - Present`;

  const direct = asCleanText(
    firstPresent(
      currentPos,
      "duration",
      "duration_short",
      "date_range",
      "dateRange",
      "dates"
    ) ||
      firstPresent(item, "experienceText", "currentRoleDuration")
  );
  return direct || "---";
}

function formatEmployees(item, companyObj, currentPos, enrichedCompany = {}) {
  const rawRange =
    firstPresent(enrichedCompany, "company_size", "employeeCountRange", "employees") ||
    firstPresent(companyObj, "employeeCountRange", "staffCountRange", "employees", "company_size", "companySize", "size") ||
    firstPresent(item, "company_size", "companySize", "employeeCountRange", "employees", "companyEmployees") ||
    firstPresent(currentPos, "company_size", "companySize", "employees");

  if (rawRange && typeof rawRange === "object") {
    const start = rawRange.start ?? rawRange.min ?? "";
    const end = rawRange.end ?? rawRange.max ?? "";
    if (start !== "" && end !== "") return `${start} - ${end}`;
    if (start !== "") return `${start} -`;
    if (end !== "") return `1 - ${end}`;
  }

  const count =
    firstPresent(enrichedCompany, "employees_in_linkedin", "employee_count", "staffCount") ??
    firstPresent(companyObj, "staffCount", "employee_count", "employeeCount", "employees_in_linkedin") ??
    firstPresent(item, "company_employee_count", "companyEmployeeCount", "companyStaffCount");

  const text = asCleanText(rawRange)
    .replace(/\bemployees?\b/gi, "")
    .trim();
  if (text) {
    // Normalize ranges like "5,001-10,000" -> "5001 - 10000", "10,001+" -> "10001 -"
    const plusMatch = /^(\d[\d,]*)\s*\+$/.exec(text);
    if (plusMatch) return `${plusMatch[1].replaceAll(",", "")} -`;
    const dashMatch = /^(\d[\d,]*)\s*[-–]\s*(\d[\d,]*)$/.exec(text);
    if (dashMatch) {
      return `${dashMatch[1].replaceAll(",", "")} - ${dashMatch[2].replaceAll(",", "")}`;
    }
    return text;
  }

  if (count !== "" && Number.isFinite(Number(count))) {
    const n = Number(count);
    if (n > 10000) return "10001 -";
    if (n >= 5001) return "5001 - 10000";
    if (n >= 1001) return "1001 - 5000";
    if (n >= 501) return "501 - 1000";
    if (n >= 201) return "201 - 500";
    if (n >= 51) return "51 - 200";
    if (n >= 11) return "11 - 50";
    if (n >= 1) return "1 - 10";
  }

  return "";
}

export function formatScrappedAt(rawTimestamp) {
  const dt = rawTimestamp ? new Date(rawTimestamp) : new Date();
  if (Number.isNaN(dt.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())} ${pad(
    dt.getUTCHours()
  )}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}`;
}

function normalizeCompanyName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/\b(inc|incorporated|llc|ltd|limited|corp|corporation|pvt|co|company)\b\.?/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function computeScrapStatus(uploadedCompany, currentCompany, hasData) {
  if (!hasData) return "Failed to scrap";
  if (!uploadedCompany) return "Scrapped successfully";
  if (!currentCompany) return "Current company unavailable";

  const up = normalizeCompanyName(uploadedCompany);
  const cur = normalizeCompanyName(currentCompany);
  if (!up || !cur) return "Scrapped successfully";
  if (up === cur || up.includes(cur) || cur.includes(up)) {
    return "Uploaded company matches with scrapped company";
  }
  return "Uploaded company does not match scrapped company";
}

function extractGeoUrnId(item, currentPos) {
  const candidates = [
    item?.geoUrn,
    item?.geo_urn,
    item?.locationUrn,
    item?.location_urn,
    item?.geoLocationUrn,
    item?.geoUrnId,
    item?.geoId,
    item?.geo_id,
    item?.locationId,
    item?.location_id,
    item?.geo?.urn,
    item?.geo?.geoUrn,
    item?.geo?.id,
    item?.geoLocation?.urn,
    item?.geoLocation?.geoUrn,
    item?.locationObj?.geoUrn,
    currentPos?.geoUrn,
    currentPos?.geo_urn,
    currentPos?.locationUrn,
    currentPos?.location_urn,
    currentPos?.geoLocationUrn,
    currentPos?.geoId,
    currentPos?.geo_id,
    currentPos?.geo?.urn,
    currentPos?.geoLocation?.urn,
    currentPos?.locationObj?.geoUrn,
  ];

  for (const raw of candidates) {
    if (raw === undefined || raw === null || raw === "") continue;
    const str = String(raw).trim();
    if (!str) continue;

    // Handle urn:li:geo:103644278 or urn:li:fs_geo:103644278
    if (/^urn:li:/i.test(str)) {
      const tail = str.split(":").pop()?.trim();
      if (tail) return tail;
    }

    // Handle full search URL if Apify already returned one
    const urlMatch = /geoUrn=([^&]+)/i.exec(str);
    if (urlMatch) {
      try {
        const decoded = decodeURIComponent(urlMatch[1]).replace(/[\[\]"']/g, "").trim();
        if (decoded) return decoded;
      } catch {
        // continue
      }
    }

    // Plain numeric or identifier string (strip surrounding brackets/quotes if any)
    const cleaned = str.replace(/[\[\]"']/g, "").trim();
    if (cleaned && !/\s/.test(cleaned)) {
      return cleaned;
    }
  }

  return "";
}

function formatExperienceLocation(item, currentPos) {
  const urnId = extractGeoUrnId(item, currentPos);
  if (!urnId) return "";
  return `https://www.linkedin.com/search/results/people/?geoUrn=["${urnId}"]`;
}

function pickCurrentPosition(item) {
  const list =
    (Array.isArray(item?.experience) && item.experience.length > 0 ? item.experience : null) ||
    (Array.isArray(item?.experiences) && item.experiences.length > 0 ? item.experiences : null) ||
    (Array.isArray(item?.positions) && item.positions.length > 0 ? item.positions : null) ||
    (Array.isArray(item?.position) && item.position.length > 0 ? item.position : null);

  if (!Array.isArray(list) || list.length === 0) return {};
  const activeOuter =
    list.find(
      (p) =>
        p &&
        typeof p === "object" &&
        (p.current ||
          p.isCurrent ||
          p.is_current ||
          /^present$|^current$/i.test(String(p.end_date || p.endDate || "")))
    ) || (typeof list[0] === "object" ? list[0] : {});

  // LinkedIn groups multiple roles at one company into `outer.positions[]`
  if (Array.isArray(activeOuter?.positions) && activeOuter.positions.length > 0) {
    const innerActive =
      activeOuter.positions.find(
        (p) =>
          p &&
          typeof p === "object" &&
          (p.current ||
            p.isCurrent ||
            p.is_current ||
            /^present$|^current$/i.test(String(p.end_date || p.endDate || "")))
      ) || activeOuter.positions[0];

    return {
      ...activeOuter,
      ...(typeof innerActive === "object" ? innerActive : {}),
      duration:
        innerActive?.duration ||
        innerActive?.duration_short ||
        activeOuter?.duration ||
        activeOuter?.duration_short,
    };
  }
  return activeOuter || {};
}

export function flattenProfile(
  item,
  fallbackUrl = "",
  { sNo = 1, fetchedAt = "", meta = {} } = {}
) {
  const src = item && typeof item === "object" ? item : {};
  const hasData = Object.keys(src).length > 0 && src.success !== false && !src.error_code;

  const currentPos = pickCurrentPosition(src);
  const companyObj =
    (src.current_company && typeof src.current_company === "object" ? src.current_company : null) ||
    (src.currentCompany && typeof src.currentCompany === "object" ? src.currentCompany : null) ||
    (src.company && typeof src.company === "object" ? src.company : null) ||
    (src.companyDetails && typeof src.companyDetails === "object" ? src.companyDetails : null) ||
    {};
  const enrichedCompany =
    src._company && typeof src._company === "object" ? src._company : {};

  const uploadedEmail = asCleanText(meta.email);
  const uploadedFirst = asCleanText(meta.firstName);
  const uploadedLast = asCleanText(meta.lastName);
  const uploadedCompany = asCleanText(meta.company);

  let firstName = asCleanText(firstPresent(src, "first_name", "firstName")) || uploadedFirst;
  let lastName = asCleanText(firstPresent(src, "last_name", "lastName")) || uploadedLast;
  let fullName = asCleanText(firstPresent(src, "full_name", "fullName", "name"));

  if (!fullName && (firstName || lastName)) {
    fullName = `${firstName} ${lastName}`.trim();
  }
  if (fullName && (!firstName || !lastName)) {
    const tokens = fullName.split(/\s+/);
    if (!firstName && tokens.length >= 1) firstName = tokens[0];
    if (!lastName && tokens.length >= 2) lastName = tokens.slice(1).join(" ");
  }

  const email =
    uploadedEmail ||
    asCleanText(firstPresent(src, "email", "emails", "contactEmail", "workEmail"));

  const currentCompany = asCleanText(
    firstPresent(enrichedCompany, "name") ||
      firstPresent(src, "current_company_name", "companyName", "currentCompanyName", "company_name") ||
      firstPresent(companyObj, "name", "companyName", "company_name") ||
      firstPresent(currentPos, "company_name", "companyName", "company", "organization") ||
      (typeof src.company === "string" ? src.company : "")
  );

  const companyDisplay = uploadedCompany || currentCompany;

  const linkedinUrl =
    asCleanText(
      firstPresent(src, "profileUrl", "linkedin_url", "linkedinUrl", "url", "input_url", "inputUrl") ||
        src?.input?.url
    ) || fallbackUrl;

  const designation = asCleanText(
    firstPresent(companyObj, "title", "position", "job_title") ||
      firstPresent(currentPos, "title", "job_title", "jobTitle", "position", "role") ||
      firstPresent(src, "position", "job_title", "jobTitle", "designation", "title", "subtitle", "occupation")
  );

  const employees = formatEmployees(src, companyObj, currentPos, enrichedCompany);
  const experience = hasData ? formatExperience(currentPos, src) : "---";
  const employmentType = asCleanText(
    firstPresent(currentPos, "employment_type", "employmentType", "type") ||
      firstPresent(companyObj, "employment_type", "employmentType") ||
      firstPresent(src, "employment_type", "employmentType")
  );

  const industry = asCleanText(
    firstPresent(enrichedCompany, "industries", "industry") ||
      firstPresent(src, "industry", "company_industry", "companyIndustry") ||
      firstPresent(companyObj, "industries", "industry")
  );

  const location = asCleanText(
    firstPresent(src, "location", "geoLocationName", "addressWithCountry") ||
      [
        firstPresent(src, "city"),
        firstPresent(src, "country", "countryName", "country_code"),
      ]
        .filter(Boolean)
        .join(", ") ||
      firstPresent(companyObj, "location") ||
      firstPresent(currentPos, "location")
  );

  const headline = asCleanText(
    firstPresent(src, "headline", "subtitle", "position", "occupation") ||
      (designation && currentCompany ? `${designation} at ${currentCompany}` : designation)
  );
  const scrappedAt = formatScrappedAt(fetchedAt || src.fetched_at || src.scrappedAt);
  const scrapStatus = computeScrapStatus(uploadedCompany, currentCompany, hasData);
  const experienceLocation = hasData ? formatExperienceLocation(src, currentPos) : "";

  const row = {
    "S.no": String(sNo),
    Email: email,
    "First Name": firstName,
    "Last Name": lastName,
    Company: companyDisplay,
    "Linkedin URL": linkedinUrl,
    Status: hasData ? "Scrapped" : "Failed",
    "Data Collection status": hasData ? "Done" : "Failed",
    "Full Name": fullName,
    Designation: designation,
    "Current Company": currentCompany,
    Employees: employees,
    Experience: experience,
    "Employment Type": employmentType,
    Industry: industry,
    Location: location,
    "Scrap Status": scrapStatus,
    "Scrapped At": scrappedAt,
    Headline: headline,
    "Experience Location": experienceLocation,
  };

  const sanitized = {};
  for (const key of REPORT_HEADERS) {
    sanitized[key] = sanitizeCsvCell(row[key] ?? "");
  }
  return sanitized;
}

export function buildReportRows(records, metadataByUrl = {}) {
  const safeMeta = metadataByUrl && typeof metadataByUrl === "object" ? metadataByUrl : {};
  return records.map((rec, index) => {
    const rawItem = rec?.data ?? rec;
    const fallbackUrl = rec?.normalized_url || "";
    const meta =
      safeMeta[fallbackUrl] ||
      safeMeta[String(fallbackUrl).toLowerCase()] ||
      rec?.meta ||
      {};
    return flattenProfile(rawItem, fallbackUrl, {
      sNo: index + 1,
      fetchedAt: rec?.fetched_at || "",
      meta,
    });
  });
}

export function profilesToCsvString(records, metadataByUrl = {}) {
  const rows = buildReportRows(records, metadataByUrl);
  const lines = [REPORT_HEADERS.map(escapeCsvField).join(",")];
  for (const row of rows) {
    lines.push(REPORT_HEADERS.map((h) => escapeCsvField(row[h] ?? "")).join(","));
  }
  return lines.join("\r\n");
}
