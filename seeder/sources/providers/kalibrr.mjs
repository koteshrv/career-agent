// @ts-check
/** @typedef {import("./_types.js").Provider} Provider */
/** @typedef {import("./_types.js").PortalEntry} PortalEntry */
/** @typedef {import("./_types.js").Context} Context */
/** @typedef {import("./_types.js").Job} Job */

import { fetchJsonWithRetry, sleep } from "./_http.mjs";
import { safeEncodeURIComponent } from "./_safe-url.mjs";

// Kalibrr provider — Southeast Asian job board (Philippines, Indonesia).
// Hits the public JSON search API used by the frontend (kalibrr.com/kjs/job_board/search).
//
// Keyless; unfiltered multi-company board. Emits postings with real employer names.

const SEARCH_URL = "https://www.kalibrr.com/kjs/job_board/search";
const TRUSTED_HOST = "www.kalibrr.com";
const DEFAULT_MAX_PAGES = 5;
const MAX_PAGES_CAP = 25;
const PAGE_SIZE = 50;
const INTER_REQUEST_DELAY_MS = 2500;

const SHORTENERS = new Set([
  "bit.ly", "forms.gle", "goo.gl", "lnkd.in", "s.id", "t.co", "tinyurl.com"
]);

/**
 * Checks if a destination URL is an opaque shortener.
 * @param {string} urlStr
 * @returns {boolean}
 */
function isShortener(urlStr) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return SHORTENERS.has(host);
  } catch {
    return false;
  }
}

/**
 * @param {any} j
 * @param {string} fallbackCompany
 * @returns {Job | null}
 */
export function normalizeJob(j, fallbackCompany) {
  if (!j || !j.id) return null;

  const encId = safeEncodeURIComponent(j.id);
  if (!encId) return null;

  const title = String(j.name || "").trim();
  if (!title) return null;

  const company = String(j.company_info?.name || j.company_name || fallbackCompany || "Southeast Asia Employer").trim();

  let url = "";
  if (j.apply_redirect_url && !isShortener(j.apply_redirect_url)) {
    url = j.apply_redirect_url;
  } else {
    const code = safeEncodeURIComponent(j.company_info?.code || "c");
    const slug = safeEncodeURIComponent(j.slug || "");
    url = `https://www.kalibrr.com/c/${code}/jobs/${encId}${slug ? "/" + slug : ""}`;
  }

  const locComponents = j.google_location?.address_components;
  const locParts = [locComponents?.city, locComponents?.region, locComponents?.country].filter(Boolean);
  const location = locParts.join(", ") || "Southeast Asia";

  const posted = Date.parse(j.activated_at || j.created_at || "");
  const description = j.description ? String(j.description).trim() : "";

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
  id: "kalibrr",

  detect(entry) {
    if (entry?.provider === "kalibrr") return { url: SEARCH_URL };
    if (entry?.careers_url && /kalibrr\.com/i.test(entry.careers_url)) {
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

      const offset = (page - 1) * PAGE_SIZE;
      const targetUrl = new URL(SEARCH_URL);
      if (targetUrl.hostname !== TRUSTED_HOST) {
        throw new Error(`kalibrr: untrusted host ${targetUrl.hostname}`);
      }
      targetUrl.searchParams.set("limit", String(PAGE_SIZE));
      targetUrl.searchParams.set("offset", String(offset));
      targetUrl.searchParams.set("job_function", "IT and Software");

      const res = /** @type {any} */ (await fetchJsonWithRetry(ctx, targetUrl.href, {
        method: "GET",
        headers: { "Accept": "application/json" },
        redirect: "error",
      }));

      const items = res?.jobs;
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
