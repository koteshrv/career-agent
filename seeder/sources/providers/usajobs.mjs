// @ts-check
/** @typedef {import("./_types.js").Provider} Provider */
/** @typedef {import("./_types.js").PortalEntry} PortalEntry */
/** @typedef {import("./_types.js").Context} Context */
/** @typedef {import("./_types.js").Job} Job */

import { fetchJsonWithRetry, sleep } from "./_http.mjs";
import { safeEncodeURIComponent } from "./_safe-url.mjs";

// USAJOBS provider — official job search API of the United States Federal Government.
// Programmatic access via the Open Data API (https://developer.usajobs.gov/).
//
// Keyed source: reads USAJOBS_API_KEY and USAJOBS_EMAIL from environment variables.
// When unconfigured, safely skips network requests and logs instructions.

const SEARCH_URL = "https://data.usajobs.gov/api/search";
const TRUSTED_HOST = "data.usajobs.gov";
const DEFAULT_MAX_PAGES = 5;
const MAX_PAGES_CAP = 50;
const PAGE_SIZE = 100;
const INTER_REQUEST_DELAY_MS = 2500;

/**
 * @param {any} item
 * @param {string} fallbackCompany
 * @returns {Job | null}
 */
export function normalizeJob(item, fallbackCompany) {
  const d = item?.MatchedObjectDescriptor;
  if (!d) return null;
  const title = String(d.PositionTitle || "").trim();
  const rawUri = String(d.PositionURI || "").trim();
  if (!title || !rawUri) return null;

  const url = rawUri.replace(":443/", "/");
  const company = String(d.OrganizationName || d.DepartmentName || fallbackCompany || "US Federal Government").trim();

  let location = "";
  if (Array.isArray(d.PositionLocation) && d.PositionLocation.length > 0) {
    location = String(d.PositionLocation[0]?.LocationName || "").trim();
  }
  if (!location) {
    location = String(d.PositionLocationDisplay || "United States").trim();
  }

  const posted = d.PositionStartDate ? Date.parse(d.PositionStartDate) : NaN;

  return {
    title,
    company,
    location,
    url,
    ...(Number.isFinite(posted) ? { postedAt: posted } : {}),
  };
}

/** @type {Provider} */
export default {
  id: "usajobs",

  detect(entry) {
    if (entry?.provider === "usajobs") return { url: SEARCH_URL };
    if (entry?.careers_url && /data\.usajobs\.gov|usajobs\.gov/i.test(entry.careers_url)) {
      return { url: SEARCH_URL };
    }
    return null;
  },

  async fetch(entry, ctx) {
    const apiKey = process.env.USAJOBS_API_KEY;
    const email = process.env.USAJOBS_EMAIL || "careeragent@example.com";

    if (!apiKey) {
      console.warn("usajobs: USAJOBS_API_KEY environment variable not set; skipping live pull (register at developer.usajobs.gov)");
      return [];
    }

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
        throw new Error(`usajobs: untrusted host ${targetUrl.hostname}`);
      }
      targetUrl.searchParams.set("ResultsPerPage", String(PAGE_SIZE));
      targetUrl.searchParams.set("Page", String(page));

      const res = await fetchJsonWithRetry(ctx, targetUrl.href, {
        method: "GET",
        headers: {
          "Authorization-Key": apiKey,
          "User-Agent": email,
          "Host": TRUSTED_HOST,
        },
        redirect: "error",
      });

      const items = res?.SearchResult?.SearchResultItems;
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
