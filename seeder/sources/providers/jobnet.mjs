// @ts-check
/** @typedef {import("./_types.js").Provider} Provider */
/** @typedef {import("./_types.js").PortalEntry} PortalEntry */
/** @typedef {import("./_types.js").Context} Context */
/** @typedef {import("./_types.js").Job} Job */

import { fetchJsonWithRetry, sleep } from "./_http.mjs";
import { safeEncodeURIComponent } from "./_safe-url.mjs";

// Jobnet Denmark provider — Danish Public Employment Service (Styrelsen for Arbejdsmarked og Rekruttering - STAR).
// Programmatic access via the public BFF FindJob API. Open government vacancy portal.
// Keyless; public endpoint with x-csrf header.

const SEARCH_URL = "https://jobnet.dk/bff/FindJob/Search";
const CANONICAL_BASE = "https://job.jobnet.dk/CV/FindWork/Details/";
const TRUSTED_HOST = "jobnet.dk";
const DEFAULT_MAX_PAGES = 5;
const MAX_PAGES_CAP = 25;
const PAGE_SIZE = 20;
const INTER_REQUEST_DELAY_MS = 2500;

/**
 * @param {any} ad
 * @param {string} fallbackCompany
 * @returns {Job | null}
 */
export function normalizeJob(ad, fallbackCompany) {
  if (!ad || !ad.jobAdId) return null;

  const encId = safeEncodeURIComponent(ad.jobAdId);
  if (!encId) return null;

  const title = String(ad.title || "").trim();
  if (!title) return null;

  const company = String(ad.hiringOrgName || fallbackCompany || "Dansk Virksomhed").trim();
  const url = ad.jobAdUrl || `${CANONICAL_BASE}${encId}`;

  const locParts = [ad.postalDistrictName, ad.country || "Denmark"].filter(Boolean);
  const location = locParts.join(", ") || "Denmark";

  const posted = ad.publicationDate ? Date.parse(ad.publicationDate) : NaN;
  const description = ad.description ? String(ad.description).trim() : "";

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
  id: "jobnet",

  detect(entry) {
    if (entry?.provider === "jobnet") return { url: SEARCH_URL };
    if (entry?.careers_url && /jobnet\.dk/i.test(entry.careers_url)) {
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

    const jobs = [];
    const seen = new Set();

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_REQUEST_DELAY_MS, ctx);

      const targetUrl = new URL(SEARCH_URL);
      if (targetUrl.hostname !== TRUSTED_HOST) {
        throw new Error(`jobnet: untrusted host ${targetUrl.hostname}`);
      }
      targetUrl.searchParams.set("PageNumber", String(page));
      targetUrl.searchParams.set("ResultsPerPage", String(PAGE_SIZE));
      targetUrl.searchParams.set("OrderType", "PublicationDate");

      const res = /** @type {any} */ (await fetchJsonWithRetry(ctx, targetUrl.href, {
        method: "GET",
        headers: {
          "x-csrf": "1",
          "Accept": "application/json",
        },
        redirect: "error",
      }));

      const items = res?.jobAds;
      if (!Array.isArray(items) || items.length === 0) break;

      let fresh = 0;
      for (const item of items) {
        const job = normalizeJob(item, entry.name);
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
