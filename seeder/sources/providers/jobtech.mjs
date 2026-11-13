// @ts-check
/** @typedef {import("./_types.js").Provider} Provider */
/** @typedef {import("./_types.js").PortalEntry} PortalEntry */
/** @typedef {import("./_types.js").Context} Context */
/** @typedef {import("./_types.js").Job} Job */

import { fetchJsonWithRetry, sleep } from "./_http.mjs";
import { safeEncodeURIComponent } from "./_safe-url.mjs";

// JobTech Sweden provider — Arbetsförmedlingen (Swedish Public Employment Service) JobStream API.
// Bulk mirror of Platsbanken vacancies. Open Government Data under CC0 / Open Data Directive.
// Keyless public streaming endpoint.

const STREAM_URL = "https://jobstream.api.jobtechdev.se/stream";
const TRUSTED_HOST = "jobstream.api.jobtechdev.se";
const DEFAULT_MAX_ITEMS = 500;
const MAX_ITEMS_CAP = 5000;
const INTER_REQUEST_DELAY_MS = 2500;

/**
 * @param {any} item
 * @param {string} fallbackCompany
 * @returns {Job | null}
 */
export function normalizeJob(item, fallbackCompany) {
  if (!item || !item.id || item.removed) return null;

  const encId = safeEncodeURIComponent(item.id);
  if (!encId) return null;

  const title = String(item.headline || "").trim();
  if (!title) return null;

  const company = String(item.employer?.workplace || item.employer?.name || fallbackCompany || "Arbetsgivare i Sverige").trim();
  const url = item.webpage_url || `https://arbetsformedlingen.se/platsbanken/annonser/${encId}`;

  const locParts = [
    item.workplace_address?.municipality,
    item.workplace_address?.region,
    item.workplace_address?.country || "Sweden",
  ].filter(Boolean);
  const location = locParts.join(", ") || "Sweden";

  const posted = item.publication_date ? Date.parse(item.publication_date) : NaN;
  const description = item.description?.text_formatted || item.description?.text;

  return {
    title,
    company,
    location,
    url,
    ...(description ? { description: String(description).trim() } : {}),
    ...(Number.isFinite(posted) ? { postedAt: posted } : {}),
  };
}

/** @type {Provider} */
export default {
  id: "jobtech",

  detect(entry) {
    if (entry?.provider === "jobtech") return { url: STREAM_URL };
    if (entry?.careers_url && /jobtechdev\.se|arbetsformedlingen\.se/i.test(entry.careers_url)) {
      return { url: STREAM_URL };
    }
    return null;
  },

  async fetch(entry, ctx) {
    const targetUrl = new URL(STREAM_URL);
    if (targetUrl.hostname !== TRUSTED_HOST) {
      throw new Error(`jobtech: untrusted host ${targetUrl.hostname}`);
    }

    // Default stream window: 24h trailing
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 19);
    targetUrl.searchParams.set("date", since);

    const maxItems = Number.isInteger(entry?.max_pages) && (entry.max_pages ?? 0) > 0
      ? Math.min((entry.max_pages ?? 1) * 100, MAX_ITEMS_CAP)
      : DEFAULT_MAX_ITEMS;

    await sleep(INTER_REQUEST_DELAY_MS, ctx);

    const items = /** @type {any} */ (await fetchJsonWithRetry(ctx, targetUrl.href, {
      method: "GET",
      headers: { "Accept": "application/json" },
      redirect: "error",
      timeoutMs: 30_000,
    }));

    if (!Array.isArray(items)) return [];

    const jobs = [];
    const seen = new Set();

    for (const item of items) {
      const job = normalizeJob(item, entry.name);
      if (!job || seen.has(job.url)) continue;
      seen.add(job.url);
      jobs.push(job);
      if (jobs.length >= maxItems) break;
    }

    return jobs;
  },
};
