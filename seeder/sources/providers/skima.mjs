// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Skima provider (tracked_companies) — the public careers site every Skima AI
// customer gets, either at `https://<tenant>.skima.ai/` or on a CNAME'd custom
// domain such as careers.nykaa.com. One module for all tenants.
//
// There is no public JSON API: the site is an Astro SSR page whose job list is
// in the HTML (`/<job-uuid>` cards, 10 per page, `?page=N`, `data-last-page`).
// A tenant is picked by the Host header, so a custom domain is the tenant id and
// cannot be allowlisted statically. Instead: https only, no port/credentials,
// a DNS name (no IP literal), and the page must carry Skima's own marker or the
// fetch throws. Custom domains therefore need an explicit `provider: skima`;
// `detect()` only claims `*.skima.ai`. The list carries no description or date.

import { isIP } from 'node:net';
import { fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';

const MARKER = 'skima-search-jobs-input';
const NOT_TENANT = new Set(['www', 'app', 'api', 'docs', 'careers']);
const DEFAULT_MAX_PAGES = 50;
const MAX_PAGES_CAP = 200;
const INTER_PAGE_DELAY_MS = 200;
const CARD_RE = /<a href="\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"[^>]*text-lg[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a href="\/[0-9a-f-]{36}"[^>]*text-lg|<div[^>]*data-pagination-container|$)/gi;
const SPAN_RE = /<span class="break-all text-sm"[^>]*>([\s\S]*?)<\/span>/i;

const clean = (s) => decodeEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** `https://<host>` for a usable careers_url, or null. */
export function resolveOrigin(entry, { skimaOnly = false } = {}) {
  try {
    const u = new URL(entry?.careers_url);
    const host = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
    if (!host.includes('.') || isIP(host.replace(/^\[|\]$/g, ''))) return null;
    const m = /^([a-z0-9-]+)\.skima\.ai$/.exec(host);
    if (skimaOnly && !m) return null;
    if (m && NOT_TENANT.has(m[1])) return null;
    return `https://${host}`;
  } catch {
    return null;
  }
}

/**
 * Parse one listing page. Exported for tests. Throws when the page is not a
 * Skima careers page; a tenant with no postings returns lastPage 1, jobs [].
 * @param {string} html
 * @param {string} company
 * @param {string} origin
 */
export function parseSkimaPage(html, company, origin) {
  if (typeof html !== 'string' || !html.includes(MARKER)) {
    throw new Error('skima: response is not a Skima careers page (marker missing)');
  }
  const jobs = [];
  for (const m of html.matchAll(CARD_RE)) {
    const title = clean(m[2]);
    if (!title) continue;
    const loc = SPAN_RE.exec(m[3]);
    jobs.push({ title, url: `${origin}/${m[1]}`, company, location: loc ? clean(loc[1]) : '' });
  }
  const last = Number(/data-last-page="(\d+)"/.exec(html)?.[1]);
  return { jobs, lastPage: Number.isInteger(last) && last > 0 ? last : 1 };
}

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
}

/** @type {Provider} */
export default {
  id: 'skima',

  detect(entry) {
    const origin = resolveOrigin(entry, { skimaOnly: true });
    return origin ? { url: origin + '/' } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) throw new Error('skima: careers_url must be an https Skima careers host (e.g. https://acme.skima.ai/ or a CNAME custom domain)');
    const company = entry.name || entry.company || new URL(origin).hostname;
    const ctxMax = Number(ctx?.maxPages);
    const limit = Math.min(resolveMaxPages(entry), ctxMax > 0 ? ctxMax : Infinity);
    const seen = new Set();
    const jobs = [];
    for (let page = 1; page <= limit; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const html = await fetchTextWithRetry(ctx, `${origin}/${page > 1 ? `?page=${page}` : ''}`, { redirect: 'error', headers: { accept: 'text/html' } });
      const { jobs: batch, lastPage } = parseSkimaPage(html, company, origin);
      for (const j of batch) if (!seen.has(j.url)) { seen.add(j.url); jobs.push(j); }
      if (!batch.length || page >= lastPage) return jobs;
      if (page === limit && !(ctxMax > 0)) console.warn(`skima: ${company} truncated at ${limit} pages; raise max_pages on this entry`);
    }
    return jobs;
  },
};
