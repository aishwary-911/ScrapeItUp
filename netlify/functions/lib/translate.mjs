/**
 * Batch English translator for non-English Job Titles and Headlines in scraped profile outputs.
 * Uses fast in-memory deduplication/caching, bounded-concurrency Google Translate gtx calls,
 * and deterministic offline fallbacks so outputs never stall or fail.
 */

const TRANSLATE_CACHE_MAX = 2000;
const translationCache = new Map();

// Common harmless ASCII/typography punctuation allowed inside plain English strings
const HARMLESS_NON_ASCII = /[\u2010-\u2015\u2018-\u201F\u2022\u2026\u00B7\u00A0\u2122\u00AE\u00A9]/g;

// Clear non-English occupational words/connectors written using plain ASCII letters
const FOREIGN_LATIN_TITLE_RE =
  /\b(directeur|directrice|direktor|direttore|diretor|gerente|desarrollador|desarrolladora|ingeniero|ingeniera|desenvolvedor|desenvolvedora|engenheiro|engenheira|responsable|fondateur|fondatrice|stagiaire|alternant|consultor|consultora|amministratore|delegato|vertriebsleiter|geschaeftsfuehrer|mitarbeiter|geschaeftsfuehrung|inhaber|prokurist|referent|sachbearbeiter|berater|wissenschaftlicher|onderzoeker|zaakvoerder|bedrijfsleider|medewerker|venditore|imprenditore|consulente|stagista|empleado|empleada|encargado|asistente|jefe|coordenador|chercheur|comptable|enseignant|avocat|chef de projet|charg[ee] de|conseiller|analista|chez|bei|del|de la|dos|das|avec|und|fuer|sobre)\b/i;

const OFFLINE_PHRASE_FALLBACK = new Map([
  ["geschaeftsfuehrer", "Managing Director"],
  ["geschäftsführer", "Managing Director"],
  ["directeur général", "Managing Director"],
  ["directeur general", "Managing Director"],
  ["développeur full stack", "Full Stack Developer"],
  ["developpeur full stack", "Full Stack Developer"],
  ["ingénieur logiciel", "Software Engineer"],
  ["ingenieur logiciel", "Software Engineer"],
  ["desarrollador de software", "Software Developer"],
  ["ingeniero de software", "Software Engineer"],
  ["desenvolvedor de software", "Software Developer"],
  ["gerente de ventas", "Sales Manager"],
  ["gerente de proyectos", "Project Manager"],
  ["chef de projet", "Project Manager"],
  ["direttore generale", "General Manager"],
  ["amministratore delegato", "Chief Executive Officer"],
  ["responsable commercial", "Sales Manager"],
  ["softwareentwickler", "Software Developer"],
  ["vertriebsleiter", "Sales Director"],
  ["fondateur", "Founder"],
  ["fondatrice", "Founder"],
  ["stagiaire", "Intern"],
]);

function setCachedTranslation(source, translated) {
  if (translationCache.size >= TRANSLATE_CACHE_MAX) {
    const oldestKey = translationCache.keys().next().value;
    if (oldestKey !== undefined) translationCache.delete(oldestKey);
  }
  translationCache.set(source, translated);
}

/**
 * Returns true only when text appears to contain non-English words or non-ASCII script letters.
 */
export function needsEnglishTranslation(rawText) {
  const str = String(rawText || "").trim();
  if (!str || str === "---") return false;

  const stripped = str.replace(HARMLESS_NON_ASCII, " ");
  // Check any non-ASCII Unicode letters (accents, CJK, Cyrillic, Arabic, Hindi, etc.)
  if (/[^\x00-\x7F]/.test(stripped) && /\p{L}/u.test(stripped.replace(/[\x00-\x7F]/g, ""))) {
    return true;
  }

  return FOREIGN_LATIN_TITLE_RE.test(str);
}

function fallbackTranslateOffline(text) {
  const key = String(text || "").trim().toLowerCase();
  if (OFFLINE_PHRASE_FALLBACK.has(key)) {
    return OFFLINE_PHRASE_FALLBACK.get(key);
  }
  // Phrase prefix/token replacement fallback when offline
  let out = String(text || "").trim();
  for (const [k, v] of OFFLINE_PHRASE_FALLBACK.entries()) {
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`\\b${escaped}\\b`, "gi"), v);
  }
  out = out
    .replace(/\bchez\b/gi, "at")
    .replace(/\bbei\b/gi, "at")
    .replace(/\bfür\b/gi, "for")
    .replace(/\bund\b/gi, "and")
    .replace(/\bavec\b/gi, "with");
  return out;
}

export async function translateSingleToEnglish(
  text,
  { fetchImpl = fetch, timeoutMs = 3500 } = {}
) {
  const clean = String(text || "").trim();
  if (!clean || !needsEnglishTranslation(clean)) {
    return clean;
  }

  if (translationCache.has(clean)) {
    return translationCache.get(clean);
  }

  try {
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(timeoutMs)
        : undefined;

    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q=${encodeURIComponent(
      clean
    )}`;

    const res = await fetchImpl(url, {
      method: "GET",
      ...(signal ? { signal } : {}),
    });

    if (res.ok) {
      const data = await res.json();
      const detectedLang = String(data?.[2] || "").toLowerCase();
      const translated = Array.isArray(data?.[0])
        ? data[0]
            .map((seg) => (Array.isArray(seg) ? String(seg[0] || "") : ""))
            .join("")
            .trim()
        : "";

      if (translated) {
        // If Google detected source language was already English, preserve original capitalization/wording
        const finalVal = detectedLang === "en" ? clean : translated;
        setCachedTranslation(clean, finalVal);
        return finalVal;
      }
    }
  } catch {
    // Gracefully fall back if offline or timed out
  }

  const fallback = fallbackTranslateOffline(clean);
  if (fallback !== clean) {
    setCachedTranslation(clean, fallback);
  }
  return fallback;
}

/**
 * Deduplicate and translate unique non-English strings to English with bounded concurrency.
 */
export async function translateTextsToEnglish(
  texts,
  { fetchImpl = fetch, timeoutMs = 3500, concurrency = 8 } = {}
) {
  const unique = [];
  const seen = new Set();
  for (const t of texts || []) {
    const clean = String(t || "").trim();
    if (!clean || seen.has(clean) || !needsEnglishTranslation(clean)) continue;
    seen.add(clean);
    unique.push(clean);
  }

  const result = new Map();
  if (unique.length === 0) return result;

  const limit = Math.max(1, Math.min(Number(concurrency) || 8, 12));
  let cursor = 0;

  async function worker() {
    while (cursor < unique.length) {
      const idx = cursor;
      cursor += 1;
      const src = unique[idx];
      const translated = await translateSingleToEnglish(src, { fetchImpl, timeoutMs });
      result.set(src, translated);
    }
  }

  const workers = Array.from({ length: Math.min(limit, unique.length) }, () => worker());
  await Promise.all(workers);
  return result;
}

export function clearTranslationCacheForTest() {
  translationCache.clear();
}
