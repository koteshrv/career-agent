// @ts-check
/** @typedef {import("./_types.js").Provider} Provider */
/** @typedef {import("./_types.js").PortalEntry} PortalEntry */
/** @typedef {import("./_types.js").Context} Context */
/** @typedef {import("./_types.js").Job} Job */

import { fetchJsonWithRetry, sleep } from "./_http.mjs";
import { safeEncodeURIComponent } from "./_safe-url.mjs";

// MojPosao provider — dominant regional job board in the Western Balkans (Croatia, Bosnia).
// Hits the web app search proxy API (https://mojposao.hr/api/proxy/jobs/search).
//
// Keyless; uses x-app header to route markets. Emits postings with real employer names.

const SEARCH_URL = "https://mojposao.hr/api/proxy/jobs/search";
const TRUSTED_HOST = "mojposao.hr";
const DEFAULT_MAX_PAGES = 5;
const MAX_PAGES_CAP = 25;
const INTER_REQUEST_DELAY_MS = 2500;

/**
 * @param {any} j
 * @param {any} parentItem
 * @param {string} fallbackCompany
 * @returns {Job | null}
 */
export function normalizeJob(j, parentItem, fallbackCompany) {
  if (!j || !j.id) return null;

  const encId = safeEncodeURIComponent(j.id);
  if (!encId) return null;

  const title = String(j.title || "").trim();
  if (!title) return null;

  const company = String(j.organization?.name || parentItem?.organization?.name || fallbackCompany || "Balkan Employer").trim();
  const slug = safeEncodeURIComponent(j.slug || "");
  const url = `https://mojposao.hr/posao/${encId}${slug ? "/" + slug : ""}`;

  const location = String(j.location || "Croatia").trim();
  const posted = Date.parse(j.publishedAt || j.startsAt || "");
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
  id: "mojposao",

  detect(entry) {
    if (entry?.provider === "mojposao") return { url: SEARCH_URL };
    if (entry?.careers_url && /mojposao\.hr|moj-posao\.net|mojposao\.ba/i.test(entry.careers_url)) {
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
        throw new Error(`mojposao: untrusted host ${targetUrl.hostname}`);
      }
      targetUrl.searchParams.set("page", String(page));

      const res = /** @type {any} */ (await fetchJsonWithRetry(ctx, targetUrl.href, {
        method: "GET",
        headers: {
          "x-app": "mojposao.hr",
          "Accept": "application/json",
        },
        redirect: "error",
      }));

      const items = res?.items;
      if (!Array.isArray(items) || items.length === 0) break;

      let fresh = 0;
      for (const item of items) {
        const subJobs = Array.isArray(item.jobs) && item.jobs.length > 0 ? item.jobs : [item];
        for (const j of subJobs) {
          const job = normalizeJob(j, item, entry.name);
          if (!job || seen.has(job.url)) continue;
          seen.add(job.url);
          jobs.push(job);
          fresh++;
        }
      }

      if (fresh === 0 || page >= (res.totalPages || 0)) break;
    }

    return jobs;
  },
};
