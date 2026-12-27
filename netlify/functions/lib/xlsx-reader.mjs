import zlib from "node:zlib";

import { HttpError } from "./http.mjs";
import { normalizeLinkedinUrl } from "./url.mjs";

const MAX_ZIP_ENTRIES = 128;
const MAX_ENTRY_BYTES = 20 * 1024 * 1024; // 20 MB zip-bomb safety ceiling
const MAX_ROWS = Number.POSITIVE_INFINITY;

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    const code = letters.charCodeAt(i);
    if (code < 65 || code > 90) break;
    idx = idx * 26 + (code - 64);
  }
  return Math.max(0, idx - 1);
}

/**
 * Minimal pure-Node ZIP reader supporting STORE (0) and DEFLATE (8) entries.
 */
function unzipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new HttpError(400, "Uploaded .xlsx file is invalid or empty.");
  }

  // Locate End of Central Directory (EOCD) signature 0x06054b50 near end of buffer
  const minPos = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new HttpError(400, "Uploaded file is not a valid .xlsx workbook.");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new HttpError(400, "Uploaded .xlsx file contains too many internal entries.");
  }

  const entries = new Map();
  let ptr = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new HttpError(400, "Corrupt .xlsx archive structure.");
    }

    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const uncompSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);

    if (uncompSize > MAX_ENTRY_BYTES) {
      throw new HttpError(413, "Uploaded .xlsx sheet exceeds uncompressed size limit.");
    }

    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8");
    ptr += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      continue;
    }

    const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) continue;

    const compressed = buf.subarray(dataStart, dataEnd);
    let raw;
    try {
      if (method === 0) {
        raw = compressed;
      } else if (method === 8) {
        raw = zlib.inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES });
      } else {
        continue;
      }
    } catch {
      throw new HttpError(400, "Failed to decompress .xlsx worksheet content.");
    }

    entries.set(name.replace(/\\/g, "/"), raw);
  }

  return entries;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let siMatch;
  while ((siMatch = siRe.exec(xml)) !== null) {
    const body = siMatch[1];
    // Concatenate all <t> nodes inside <si> (handles rich-text runs <r><t>)
    const parts = [];
    const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let tMatch;
    while ((tMatch = tRe.exec(body)) !== null) {
      parts.push(decodeXmlEntities(tMatch[1]));
    }
    strings.push(parts.join(""));
  }
  return strings;
}

function resolveFirstSheetPath(entries) {
  // Prefer workbook.xml + workbook.xml.rels to locate the actual first sheet path
  const wbXml = entries.get("xl/workbook.xml")?.toString("utf8") || "";
  const relsXml = entries.get("xl/_rels/workbook.xml.rels")?.toString("utf8") || "";

  if (wbXml && relsXml) {
    const firstSheetMatch = /<sheet\b[^>]*r:id="([^"]+)"/i.exec(wbXml);
    if (firstSheetMatch) {
      const targetId = firstSheetMatch[1];
      const relRe = new RegExp(
        `<Relationship\\b[^>]*Id="${targetId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*Target="([^"]+)"`,
        "i"
      );
      const relMatch = relRe.exec(relsXml);
      if (relMatch) {
        const cleanTarget = relMatch[1].replace(/^\/+/, "");
        const fullPath = cleanTarget.startsWith("xl/") ? cleanTarget : `xl/${cleanTarget}`;
        if (entries.has(fullPath)) return fullPath;
      }
    }
  }

  if (entries.has("xl/worksheets/sheet1.xml")) return "xl/worksheets/sheet1.xml";
  for (const key of entries.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(key)) return key;
  }
  return "";
}

function parseWorksheetRows(sheetXml, sharedStrings) {
  const rows = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch;

  while ((rowMatch = rowRe.exec(sheetXml)) !== null) {
    const rowContent = rowMatch[1];
    const rowArr = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch;
    let nextFallbackCol = 0;

    while ((cellMatch = cellRe.exec(rowContent)) !== null) {
      const attrs = cellMatch[1] || "";
      const inner = cellMatch[2] || "";

      const refMatch = /\br="([A-Z]+)\d+"/i.exec(attrs);
      const colIdx = refMatch ? colLettersToIndex(refMatch[1].toUpperCase()) : nextFallbackCol;
      nextFallbackCol = colIdx + 1;

      const typeMatch = /\bt="([^"]+)"/i.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : "";

      let value = "";
      if (cellType === "inlineStr") {
        const parts = [];
        const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
        let tMatch;
        while ((tMatch = tRe.exec(inner)) !== null) {
          parts.push(decodeXmlEntities(tMatch[1]));
        }
        value = parts.join("");
      } else {
        const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : "";
        if (cellType === "s") {
          const idx = Number.parseInt(rawV, 10);
          value = Number.isFinite(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : "";
        } else {
          value = rawV;
        }
      }

      rowArr[colIdx] = String(value ?? "").trim();
    }

    if (rowArr.some((cell) => cell && cell.trim())) {
      rows.push(rowArr.map((c) => c ?? ""));
    }
    if (rows.length >= MAX_ROWS + 1) break;
  }

  return rows;
}

/**
 * Parse an .xlsx buffer into an array of string arrays (header row + data rows).
 */
export function readXlsxBuffer(buffer) {
  const entries = unzipEntries(buffer);
  const sharedStringsXml = entries.get("xl/sharedStrings.xml")?.toString("utf8") || "";
  const sharedStrings = parseSharedStrings(sharedStringsXml);
  const sheetPath = resolveFirstSheetPath(entries);
  if (!sheetPath) {
    throw new HttpError(400, "No worksheet found inside uploaded .xlsx file.");
  }
  const sheetXml = entries.get(sheetPath).toString("utf8");
  return parseWorksheetRows(sheetXml, sharedStrings);
}

/**
 * Parse RFC-4180 CSV text (handles quoted commas, doubled quotes, BOM, CRLF/LF).
 */
export function readCsvText(rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let cur = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      row.push(cur.trim());
      cur = "";
    } else if ((ch === "\r" || ch === "\n") && !inQuotes) {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cur.trim());
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
      cur = "";
      if (rows.length >= MAX_ROWS + 1) break;
    } else {
      cur += ch;
    }
  }
  row.push(cur.trim());
  if (row.some((c) => c.trim()) && rows.length < MAX_ROWS + 1) {
    rows.push(row);
  }
  return rows;
}

function findHeaderIndex(headers, candidates) {
  return headers.findIndex((h) => candidates.includes(h));
}

function cleanHeader(h) {
  return String(h || "")
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function safeCleanEmail(raw) {
  const val = String(raw || "").trim();
  if (!val || val.length > 254) return "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val) ? val : "";
}

/**
 * Extract structured profile input rows ({ url, email, firstName, lastName, company })
 * from parsed spreadsheet/CSV rows. Falls back to scanning cells for LinkedIn URLs if headers vary.
 */
export function extractStructuredInputRows(matrix, maxRows = MAX_ROWS) {
  if (!Array.isArray(matrix) || matrix.length === 0) {
    throw new HttpError(400, "Uploaded file appears to be empty.");
  }

  const headers = matrix[0].map(cleanHeader);
  const urlIdx = findHeaderIndex(headers, [
    "linkedin url",
    "profile url",
    "linkedin profile url",
    "linkedin profile",
    "linkedin",
    "url",
    "person linkedin url",
    "li url",
  ]);
  const emailIdx = findHeaderIndex(headers, [
    "email",
    "email address",
    "work email",
    "business email",
    "e mail",
    "mail",
  ]);
  const firstIdx = findHeaderIndex(headers, ["first name", "firstname", "given name", "first"]);
  const lastIdx = findHeaderIndex(headers, ["last name", "lastname", "surname", "family name", "last"]);
  const fullNameIdx = findHeaderIndex(headers, ["full name", "fullname", "name"]);
  const compIdx = findHeaderIndex(headers, [
    "company",
    "company name",
    "organization",
    "account",
    "current company",
    "employer",
  ]);
  const currentCompIdx = findHeaderIndex(headers, ["current company"]);
  const desigIdx = findHeaderIndex(headers, ["designation", "title", "job title", "role", "position"]);
  const empIdx = findHeaderIndex(headers, ["employees", "company size", "staff count"]);
  const expIdx = findHeaderIndex(headers, ["experience"]);
  const empTypeIdx = findHeaderIndex(headers, ["employment type"]);
  const indIdx = findHeaderIndex(headers, ["industry"]);
  const locIdx = findHeaderIndex(headers, ["location", "city"]);
  const connIdx = findHeaderIndex(headers, ["number of connections", "connections", "connections count"]);
  const headIdx = findHeaderIndex(headers, ["headline"]);
  const expLocIdx = findHeaderIndex(headers, ["experience location"]);
  const presExpIdx = findHeaderIndex(headers, ["present experience"]);

  const seen = new Set();
  const parsed = [];
  let skippedCount = 0;

  const hasHeaderRow = urlIdx !== -1 || emailIdx !== -1;
  const startRow = hasHeaderRow ? 1 : 0;

  for (let r = startRow; r < matrix.length && parsed.length < maxRows; r += 1) {
    const cols = matrix[r] || [];
    let rawUrl = urlIdx >= 0 ? cols[urlIdx] || "" : "";

    // If URL column wasn't identified by header name, find first cell containing linkedin.com/in/
    if (!rawUrl) {
      rawUrl =
        cols.find((cell) => /linkedin\.com\/in\/[^/?#\s,"';<>]+/i.test(String(cell || ""))) || "";
    }

    if (!rawUrl) {
      if (cols.some((c) => String(c || "").trim())) skippedCount += 1;
      continue;
    }

    let normalized;
    try {
      normalized = normalizeLinkedinUrl(rawUrl).normalizedUrl;
    } catch {
      skippedCount += 1;
      continue;
    }

    if (seen.has(normalized)) continue;
    seen.add(normalized);

    let email = emailIdx >= 0 ? safeCleanEmail(cols[emailIdx]) : "";
    if (!email) {
      const foundEmail = cols.find((cell) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(cell || "").trim()));
      email = foundEmail ? safeCleanEmail(foundEmail) : "";
    }

    const readCell = (idx, maxLen = 250) =>
      idx >= 0 ? String(cols[idx] || "").trim().slice(0, maxLen) : "";

    let firstName = readCell(firstIdx, 120);
    let lastName = readCell(lastIdx, 120);
    const fullName = readCell(fullNameIdx, 160);
    if (fullName && !firstName && !lastName) {
      const tokens = fullName.split(/\s+/);
      if (tokens[0]) firstName = tokens[0];
      if (tokens.length > 1) lastName = tokens.slice(1).join(" ");
    }

    parsed.push({
      url: normalized,
      email,
      firstName,
      lastName,
      company: readCell(compIdx, 160),
      uploadedFields: {
        email,
        firstName,
        lastName,
        fullName,
        company: readCell(compIdx, 160),
        currentCompany: readCell(currentCompIdx, 160),
        designation: readCell(desigIdx, 180),
        employees: readCell(empIdx, 80),
        experience: readCell(expIdx, 120),
        employmentType: readCell(empTypeIdx, 80),
        industry: readCell(indIdx, 120),
        location: readCell(locIdx, 160),
        connections: readCell(connIdx, 40),
        headline: readCell(headIdx, 240),
        experienceLocation: readCell(expLocIdx, 160),
        presentExperience: readCell(presExpIdx, 500),
      },
    });
  }

  if (parsed.length === 0) {
    throw new HttpError(400, "No valid LinkedIn profile URLs were found in the uploaded file.");
  }

  return {
    rows: parsed,
    skipped_count: skippedCount,
    total_rows: parsed.length,
    detected_columns: {
      url: urlIdx >= 0 ? matrix[0][urlIdx] : null,
      email: emailIdx >= 0 ? matrix[0][emailIdx] : null,
      firstName: firstIdx >= 0 ? matrix[0][firstIdx] : null,
      lastName: lastIdx >= 0 ? matrix[0][lastIdx] : null,
      company: compIdx >= 0 ? matrix[0][compIdx] : null,
    },
  };
}
