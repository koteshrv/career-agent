// @ts-check
/** @typedef {import("./_types.js").Provider} Provider */
/** @typedef {import("./_types.js").PortalEntry} PortalEntry */
/** @typedef {import("./_types.js").Context} Context */
/** @typedef {import("./_types.js").Job} Job */

import { fetchTextWithRetry, sleep } from "./_http.mjs";

// Werken voor Nederland provider — official job portal of the Dutch Civil Service (Rijksoverheid).
// Reads the central XML sitemap (https://www.werkenvoornederland.nl/sitemap-vacatures.xml).
//
// Every posting URL ends in /vacatures/<slug>-<agency>-<year>-<id>, where the slug is the
// title and the code holds the employing ministry/agency acronym (e.g. DEF, RWS, FIN, CJIB).

const SITEMAP_URL = "https://www.werkenvoornederland.nl/sitemap-vacatures.xml";
const TRUSTED_HOST = "www.werkenvoornederland.nl";
const DEFAULT_MAX_ITEMS = 300;
const MAX_ITEMS_CAP = 1500;
const INTER_REQUEST_DELAY_MS = 2500;

const POSTING_RE = /\/vacatures\/([a-z0-9-]+?)-([A-Za-z]+[0-9]*)-([0-9]{4})-([0-9]+)\/?$/i;

/**
 * Capitalizes words from a hyphenated slug.
 * @param {string} slug
 * @returns {string}
 */
function titleFromSlug(slug) {
  return slug
    .split("-")
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : ""))
    .join(" ")
    .trim();
}

/**
 * Normalizes a sitemap entry URL into a Job.
 * @param {string} loc
 * @param {string} lastmod
 * @param {string} fallbackCompany
 * @returns {Job | null}
 */
export function normalizeJob(loc, lastmod, fallbackCompany) {
  const m = POSTING_RE.exec(loc);
  if (!m) return null;

  const [, slug, agency] = m;
  const title = titleFromSlug(slug);
  if (!title) return null;

  const company = agency ? `${agency} (Rijksoverheid)` : (fallbackCompany || "Rijksoverheid");
  const posted = lastmod ? Date.parse(lastmod) : NaN;

  return {
    title,
    company,
    location: "Netherlands",
    url: loc,
    ...(Number.isFinite(posted) ? { postedAt: posted } : {}),
  };
}

/** @type {Provider} */
export default {
  id: "werkenvoornederland",

  detect(entry) {
    if (entry?.provider === "werkenvoornederland") return { url: SITEMAP_URL };
    if (entry?.careers_url && /werkenvoornederland\.nl/i.test(entry.careers_url)) {
      return { url: SITEMAP_URL };
    }
    return null;
  },

  async fetch(entry, ctx) {
    const targetUrl = new URL(SITEMAP_URL);
    if (targetUrl.hostname !== TRUSTED_HOST) {
      throw new Error(`werkenvoornederland: untrusted host ${targetUrl.hostname}`);
    }

    await sleep(INTER_REQUEST_DELAY_MS, ctx);

    const xml = await fetchTextWithRetry(ctx, targetUrl.href, {
      method: "GET",
      headers: { "Accept": "application/xml, text/xml, */*" },
      redirect: "error",
      timeoutMs: 15_000,
    });

    if (!xml || typeof xml !== "string") return [];

    const locMatches = [...xml.matchAll(/<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/gi)];
    if (locMatches.length === 0) return [];

    const maxItems = Number.isInteger(entry?.max_pages) && (entry.max_pages ?? 0) > 0
      ? Math.min((entry.max_pages ?? 1) * 100, MAX_ITEMS_CAP)
      : DEFAULT_MAX_ITEMS;

    const jobs = [];
    const seen = new Set();

    for (const match of locMatches) {
      const loc = match[1]?.trim();
      const lastmod = match[2]?.trim();
      if (!loc) continue;

      const job = normalizeJob(loc, lastmod, entry.name);
      if (!job || seen.has(job.url)) continue;
      seen.add(job.url);
      jobs.push(job);

      if (jobs.length >= maxItems) break;
    }

    return jobs;
  },
};
