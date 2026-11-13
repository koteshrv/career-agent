// @ts-check
/** @typedef {import("./_types.js").Provider} Provider */
/** @typedef {import("./_types.js").PortalEntry} PortalEntry */
/** @typedef {import("./_types.js").Context} Context */
/** @typedef {import("./_types.js").Job} Job */

import { fetchJsonWithRetry, sleep } from "./_http.mjs";
import { safeEncodeURIComponent } from "./_safe-url.mjs";

// EURES provider — European Employment Services / European Commission public job mobility portal.
// Programmatic access via the public JSON search API (Open Data under Commission Decision 2011/833/EU).
// Pan-European multi-country aggregator.

const SEARCH_URL = "https://europa.eu/eures/api/jv-searchengine/public/jv-search/search";
const PORTAL_BASE = "https://europa.eu/eures/portal/jv-se/jv-details/";
const TRUSTED_HOST = "europa.eu";
const DEFAULT_MAX_PAGES = 5;
const MAX_PAGES_CAP = 20;
const PAGE_SIZE = 50;
const INTER_REQUEST_DELAY_MS = 3000; // EURES asks for polite crawling / rate control

/**
 * @param {any} jv
 * @param {string} fallbackCompany
 * @returns {Job | null}
 */
export function normalizeJob(jv, fallbackCompany) {
  if (!jv || !jv.id) return null;

  const encId = safeEncodeURIComponent(jv.id);
  if (!encId) return null;

  let title = String(jv.title || "").trim();
  let description = "";

  if (jv.translations && typeof jv.translations === "object") {
    const lang = Array.isArray(jv.availableLanguages) && jv.availableLanguages.length > 0
      ? jv.availableLanguages[0]
      : Object.keys(jv.translations)[0];
    if (lang && jv.translations[lang]) {
      if (jv.translations[lang].title) title = String(jv.translations[lang].title).trim();
      if (jv.translations[lang].description) description = String(jv.translations[lang].description).trim();
    }
  }

  if (!title) return null;

  const company = String(jv.employer?.name || fallbackCompany || "European Employer").trim();
  const url = `${PORTAL_BASE}${encId}?lang=en`;

  let location = "";
  if (jv.locationMap && typeof jv.locationMap === "object") {
    const countries = Object.keys(jv.locationMap);
    if (countries.length > 0) location = countries.join(", ");
  }
  if (!location) location = "Europe";

  const posted = typeof jv.creationDate === "number" ? jv.creationDate : Date.parse(jv.creationDate);

  return {
    title,
    company,
    location,
    url,
    ...(description ? { description } : {}),
    ...(Number.isFinite(posted) ? { postedAt: posted } : {}),
  };
}

/** @type {Provider} */
export default {
  id: "eures",

  detect(entry) {
    if (entry?.provider === "eures") return { url: SEARCH_URL };
    if (entry?.careers_url && /europa\.eu\/eures/i.test(entry.careers_url)) {
      return { url: SEARCH_URL };
    }
    return null;
  },

  async fetch(entry, ctx) {
    const entryMaxPages = Number.isInteger(entry?.max_pages) && (entry.max_pages ?? 0) > 0
      ? Math.min(entry.max_pages ?? DEFAULT_MAX_PAGES, MAX_PAGES_CAP)
      : DEFAULT_MAX_PAGES;
    const maxPages = Math.min(
      entryMaxPages,
      Number.isInteger(ctx?.maxPages) && (ctx.maxPages ?? 0) > 0 ? (ctx.maxPages ?? Infinity) : Infinity,
    );

    const targetUrl = new URL(SEARCH_URL);
    if (targetUrl.hostname !== TRUSTED_HOST) {
      throw new Error(`eures: untrusted host ${targetUrl.hostname}`);
    }

    const jobs = [];
    const seen = new Set();

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_REQUEST_DELAY_MS, ctx);

      const payload = {
        keywordCodes: [],
        subSegmentCodes: [],
        euresFlagCodes: [],
        page,
        resultsPerPage: PAGE_SIZE,
        sortSearch: "BEST_MATCH",
      };

      const res = await fetchJsonWithRetry(ctx, targetUrl.href, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
        },
        body: JSON.stringify(payload),
        redirect: "error",
      });

      const items = res?.jvs;
      if (!Array.isArray(items) || items.length === 0) break;

      let fresh = 0;
      for (const jv of items) {
        const job = normalizeJob(jv, entry.name);
        if (!job || seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
        fresh++;
      }

      if (fresh === 0 || items.length < PAGE_SIZE) break;
    }

    return jobs;
  },
};
