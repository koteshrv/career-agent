// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// C-DAC (Centre for Development of Advanced Computing) openings —
// tracked_companies: (one employer, every centre). Fixed host, so reachable
// only by an explicit `provider: cdac`.
//
// www.cdac.in/index.aspx?id=current_jobs is a hand-edited page: under the
// "Current Openings" and "Rolling Advertisements" headings, one <p> per
// advertisement — a bold title, a link to the advert page or PDF, sometimes
// sub-links ("Walk-In for Various Positions (Project Manager, ...)") and a
// "(File Type: PDF, ..., Date: 25/9/2026)" note. The "Notifications" and
// shortlist sections below are results, not openings, and are not read;
// commented-out (withdrawn) items are dropped. No closing dates are shown.
// The tech filter reads the title plus the sub-link text, so a generic
// "Walk-In Interview for Various Positions" still counts when its link names
// Project Engineer posts.
//
// careers.cdac.in (the application portal some items link to) did not answer
// from here; the row links to it as given. robots.txt: `Allow: /`, checked
// 2026-10-18.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, findCity, isNotAnOpening, filterTech } from './_india-gov.mjs';

const SITE = 'https://www.cdac.in/';
const LIST_URL = `${SITE}index.aspx?id=current_jobs`;
const HOSTS = new Set(['www.cdac.in', 'cdac.in', 'careers.cdac.in']);

const text = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

function cdacUrl(href) {
  try {
    const u = new URL(decodeEntities(href).trim(), SITE);
    return u.protocol === 'https:' && HOSTS.has(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * The openings on current_jobs. Exported for tests.
 * @param {string} html
 * @param {string} company
 */
export function parseCdacOpenings(html, company) {
  if (typeof html !== 'string' || !html.trim()) return [];
  const page = html.replace(/<!--[\s\S]*?-->/g, '');
  const start = page.search(/<h3\b[^>]*>\s*Current Openings\s*<\/h3>/i);
  if (start < 0) throw new Error('cdac: no "Current Openings" heading on current_jobs — page layout changed');
  const rest = page.slice(start);
  const end = rest.search(/<h3\b[^>]*>\s*Notifications\s*<\/h3>/i);
  const section = end < 0 ? rest : rest.slice(0, end);

  const jobs = [];
  for (const [, block] of section.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const title = text(block.match(/<strong>([\s\S]*?)<\/strong>/i)?.[1]);
    if (!title || isNotAnOpening(title)) continue;
    // The link around the title, else the first link (the advert PDF).
    const href = block.match(/<a\b[^>]*\bhref="([^"]+)"[^>]*>\s*<strong>/i)?.[1] ?? block.match(/<a\b[^>]*\bhref="([^"]+)"/i)?.[1];
    const url = href ? cdacUrl(href) : null;
    if (!url) continue;
    const description = text(block);
    const date = description.match(/Date:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i)?.[1] ?? title.match(/dated\s+(\d{1,2}[./-]\d{1,2}[./-]\d{4})/i)?.[1];
    jobs.push({ title, url, company, location: findCity(description), postedAt: parseIndianDate(date), description });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'cdac',

  detect(entry) {
    return entry?.provider === 'cdac' ? { url: LIST_URL } : null;
  },

  async fetch(entry, ctx) {
    const html = await fetchTextWithRetry(ctx, LIST_URL, { redirect: 'error', timeoutMs: 30_000 });
    const seen = new Set();
    const jobs = parseCdacOpenings(html, entry.name || 'C-DAC').filter((j) => !seen.has(j.url) && seen.add(j.url));
    return filterTech('cdac', entry, jobs, (j) => j.description);
  },
};
