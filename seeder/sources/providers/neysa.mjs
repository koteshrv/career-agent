// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Neysa — neysa.ai/careers/job-openings/ is a WordPress page (Kula job-board
// plugin) that server-renders every opening as a `.job-card` under a
// `.department-title` heading, so one plain GET returns the whole board (the
// kula.ai board itself times out). Explicit `provider: neysa` only. No dates
// or descriptions in the list.
import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';

const PAGE = 'https://neysa.ai/careers/job-openings/';
const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** @param {string} html @param {string} company */
export function parseNeysaPage(html, company) {
  if (typeof html !== 'string' || !html.includes('job-card')) {
    if (/job-openings|neysa/i.test(String(html)) && /no (current )?(open|job)/i.test(String(html))) return [];
    throw new Error('neysa: no job-card markup on job-openings page — layout changed');
  }
  const jobs = [];
  const seen = new Set();
  let dept = '';
  for (const part of html.split(/(?=<h2 class="department-title"|<div class="job-card")/)) {
    const d = part.match(/^<h2 class="department-title">([\s\S]*?)<\/h2>/);
    if (d) { dept = clean(d[1]); continue; }
    if (!part.startsWith('<div class="job-card"')) continue;
    const title = clean(part.match(/class="job-title">([\s\S]*?)<\/h3>/)?.[1]);
    const href = part.match(/href="(https:\/\/neysa\.ai\/careers\/job-openings\/\?job_id=\d+)"/)?.[1];
    const loc = clean(part.match(/details-highlight">([\s\S]*?)<\/span>/)?.[1]);
    if (!title || !href || seen.has(href)) continue;
    seen.add(href);
    jobs.push({ title, url: href, company, location: loc, ...(dept ? { department: dept } : {}) });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'neysa',
  detect: (entry) => (entry?.provider === 'neysa' ? { url: PAGE } : null),
  async fetch(entry, ctx) {
    const html = await fetchTextWithRetry(ctx, PAGE, { redirect: 'error', timeoutMs: 30_000 });
    return parseNeysaPage(html, entry.name || 'Neysa');
  },
};
