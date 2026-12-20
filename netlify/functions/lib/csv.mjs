/**
 * Flatten LinkedIn profile JSON objects and export them cleanly to CSV.
 */

export const PRIORITY_COLUMNS = [
  "input_url",
  "profile_url",
  "username",
  "first_name",
  "last_name",
  "full_name",
  "headline",
  "job_title",
  "company_name",
  "company_linkedin_url",
  "industry",
  "location",
  "country",
  "followers",
  "connections",
  "verified",
  "email",
  "about",
  "current_company_details",
  "positions_summary",
  "education_summary",
  "skills",
  "certifications_summary",
  "languages",
  "honors_summary",
];

const MAPPED_SOURCE_KEYS = new Set([
  "inputUrl",
  "url",
  "profileUrl",
  "linkedinUrl",
  "username",
  "publicIdentifier",
  "firstName",
  "lastName",
  "fullName",
  "name",
  "headline",
  "occupation",
  "jobTitle",
  "title",
  "companyName",
  "company",
  "currentCompany",
  "companyLinkedinUrl",
  "companyUrl",
  "industry",
  "location",
  "geoLocationName",
  "country",
  "countryName",
  "followerCount",
  "followers",
  "followersCount",
  "connectionCount",
  "connections",
  "connectionsCount",
  "verified",
  "isVerified",
  "verificationInfo",
  "email",
  "emails",
  "about",
  "summary",
  "bio",
  "positions",
  "experience",
  "experiences",
  "education",
  "educations",
  "skills",
  "certifications",
  "languages",
  "honors",
  "honorsAndAwards",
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

function stringifyValue(val) {
  if (val === undefined || val === null) return "";
  if (typeof val === "boolean") return val ? "true" : "false";
  if (typeof val === "number") return String(val);
  if (typeof val === "string") return val;
  if (Array.isArray(val)) {
    const allPrimitive = val.every((x) =>
      ["string", "number", "boolean"].includes(typeof x)
    );
    return allPrimitive ? val.map(String).join("; ") : JSON.stringify(val);
  }
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

function formatPositions(positions) {
  if (!positions) return "";
  if (!Array.isArray(positions)) return stringifyValue(positions);

  return positions
    .map((pos) => {
      if (!pos || typeof pos !== "object") return String(pos ?? "");
      const title = firstPresent(pos, "title", "jobTitle", "position");
      const company = firstPresent(pos, "companyName", "company", "organization");
      const start = firstPresent(pos, "startDate", "start", "from");
      const end =
        firstPresent(pos, "endDate", "end", "to") || (pos.current ? "Present" : "");
      const dateRange = [start, end].filter(Boolean).join(" - ");
      let header = [title, company].filter(Boolean).map(String).join(" @ ");
      if (dateRange) {
        header = header ? `${header} (${dateRange})` : dateRange;
      }
      const desc = firstPresent(pos, "description", "summary");
      if (desc) {
        header = header ? `${header}: ${String(desc).trim()}` : String(desc).trim();
      }
      return header;
    })
    .filter(Boolean)
    .join(" | ");
}

function formatEducations(educations) {
  if (!educations) return "";
  if (!Array.isArray(educations)) return stringifyValue(educations);

  return educations
    .map((edu) => {
      if (!edu || typeof edu !== "object") return String(edu ?? "");
      const school = firstPresent(edu, "schoolName", "school", "institution");
      const degree = firstPresent(edu, "degree", "degreeName");
      const field = firstPresent(edu, "fieldOfStudy", "field");
      const start = firstPresent(edu, "startDate", "startYear", "start");
      const end = firstPresent(edu, "endDate", "endYear", "end");
      const details = [degree, field].filter(Boolean).map(String).join(", ");
      let entry = school ? String(school) : "";
      if (details) {
        entry = entry ? `${entry} - ${details}` : details;
      }
      const years = [start, end].filter(Boolean).join("-");
      if (years) {
        entry = entry ? `${entry} (${years})` : years;
      }
      return entry;
    })
    .filter(Boolean)
    .join(" | ");
}

function formatListItems(items, nameKeys) {
  if (!items) return "";
  if (!Array.isArray(items)) return stringifyValue(items);

  return items
    .map((entry) => {
      if (typeof entry === "string") return entry;
      if (entry && typeof entry === "object") {
        const primary = firstPresent(entry, ...nameKeys);
        if (primary) {
          const extra = firstPresent(
            entry,
            "authority",
            "issuer",
            "proficiency",
            "level",
            "date"
          );
          return extra ? `${primary} (${extra})` : String(primary);
        }
        return JSON.stringify(entry);
      }
      return String(entry ?? "");
    })
    .filter(Boolean)
    .join("; ");
}

function sanitizeCsvCell(value) {
  const str = String(value ?? "");
  if (!str) return "";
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

export function flattenProfile(item, fallbackUrl = "") {
  const src = item && typeof item === "object" ? item : {};
  const positions = src.positions || src.experience || src.experiences;
  const currentPos =
    Array.isArray(positions) && positions.length > 0 && typeof positions[0] === "object"
      ? positions[0]
      : {};

  const companyVal =
    firstPresent(src, "companyName", "company") ||
    firstPresent(currentPos, "companyName", "company");

  let companyName = "";
  let companyDetails = stringifyValue(src.currentCompany);
  if (companyVal && typeof companyVal === "object") {
    companyName = String(firstPresent(companyVal, "name", "companyName"));
    companyDetails = JSON.stringify(companyVal);
  } else if (companyVal) {
    companyName = String(companyVal);
  }

  const firstName = String(firstPresent(src, "firstName"));
  const lastName = String(firstPresent(src, "lastName"));
  const fullName = String(
    firstPresent(src, "fullName", "name") || `${firstName} ${lastName}`.trim()
  );

  const flat = {
    input_url: String(firstPresent(src, "inputUrl", "url") || fallbackUrl),
    profile_url: String(
      firstPresent(src, "profileUrl", "linkedinUrl", "url") || fallbackUrl
    ),
    username: String(firstPresent(src, "username", "publicIdentifier")),
    first_name: firstName,
    last_name: lastName,
    full_name: fullName,
    headline: String(firstPresent(src, "headline", "occupation")),
    job_title: String(
      firstPresent(src, "jobTitle", "title") ||
        firstPresent(currentPos, "title", "jobTitle")
    ),
    company_name: companyName,
    company_linkedin_url: String(
      firstPresent(src, "companyLinkedinUrl", "companyUrl") ||
        firstPresent(currentPos, "companyUrl", "companyLinkedinUrl")
    ),
    industry: String(firstPresent(src, "industry")),
    location: String(firstPresent(src, "location", "geoLocationName")),
    country: String(firstPresent(src, "country", "countryName")),
    followers: String(
      firstPresent(src, "followerCount", "followers", "followersCount")
    ),
    connections: String(
      firstPresent(src, "connectionCount", "connections", "connectionsCount")
    ),
    verified: stringifyValue(
      firstPresent(src, "verified", "isVerified", "verificationInfo")
    ),
    email: stringifyValue(firstPresent(src, "email", "emails")),
    about: String(firstPresent(src, "about", "summary", "bio")),
    current_company_details: companyDetails,
    positions_summary: formatPositions(positions),
    education_summary: formatEducations(src.educations || src.education),
    skills: formatListItems(src.skills, ["name", "skill", "title"]),
    certifications_summary: formatListItems(src.certifications, [
      "name",
      "title",
      "certificationName",
    ]),
    languages: formatListItems(src.languages, ["name", "language", "title"]),
    honors_summary: formatListItems(src.honors || src.honorsAndAwards, [
      "title",
      "name",
    ]),
  };

  for (const [key, val] of Object.entries(src)) {
    if (MAPPED_SOURCE_KEYS.has(key) || Object.hasOwn(flat, key)) {
      continue;
    }
    flat[key] = stringifyValue(val);
  }

  const sanitized = {};
  for (const [k, v] of Object.entries(flat)) {
    sanitized[k] = sanitizeCsvCell(v);
  }
  return sanitized;
}

export function profilesToCsvString(records) {
  const flattenedRows = [];
  const extraColumns = [];

  for (const rec of records) {
    const rawItem = rec?.data ?? rec;
    const fallbackUrl = rec?.normalized_url || "";
    const row = flattenProfile(rawItem, fallbackUrl);
    flattenedRows.push(row);
    for (const col of Object.keys(row)) {
      if (!PRIORITY_COLUMNS.includes(col) && !extraColumns.includes(col)) {
        extraColumns.push(col);
      }
    }
  }

  const headers = [...PRIORITY_COLUMNS, ...extraColumns];
  const lines = [headers.map(escapeCsvField).join(",")];
  for (const row of flattenedRows) {
    lines.push(headers.map((h) => escapeCsvField(row[h] ?? "")).join(","));
  }
  return lines.join("\r\n");
}
