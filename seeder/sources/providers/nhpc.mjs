// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// NHPC Limited — hydro power PSU under the Ministry of Power, Government of India.
//
// Endpoint: https://www.nhpcindia.com/welcome/job
// Robots.txt: 404 (Allowed).
// Structure: server-rendered Bootstrap list, one <li class="list-group-item"> per notice:
//   - <small>: posting date, dd-mm-yyyy
//   - .col-md-7: notice title
//   - a[href*="/assests/pzi_public/job/details_"].pdf: official notice PDF
// The listing carries no closing date, so expiry is the posted-date rule in _gov-expiry.mjs
// (open while listed, capped at 6 months). Notice PDFs are linked, never fetched.

import { createHash } from 'node:crypto';
import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, findCity } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';

const SITE = 'https://www.nhpcindia.com';
const LIST_URL = `${SITE}/welcome/job`;
const COMPANY = 'NHPC Limited';
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Results, selection lists and admit cards are not openings.
const NON_OPENING_RE = /\b(?:results?|provisionally\s+selected|provisional\s+selection|selected\s+candidates?|list\s+of\s+(?:provisionally\s+)?(?:selected|qualified|shortlisted)|short-?listed|admit\s+cards?|answer\s+keys?|joining\s+instructions?|corrigendum|cancell?ation)\b/i;

/**
 * Parses the NHPC job-notice list. Exported for testing.
 * @param {string} html
 */
export function parseNhpcNotices(html) {
  if (typeof html !== 'string' || !html) return [];
  const notices = [];
  const seen = new Set();

  for (const raw of html.split('<li class="list-group-item">').slice(1)) {
    const block = raw.split('</li>')[0];
    const title = clean(block.match(/<div class="col-md-7"[^>]*>([\s\S]*?)(?:<p\b|<\/div>)/i)?.[1]);
    if (!title || NON_OPENING_RE.test(title)) continue;

    const href = block.match(/href="([^"]+\.pdf[^"]*)"/i)?.[1];
    if (!href) continue;
    let url;
    try {
      url = new URL(decodeEntities(href).trim(), SITE);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || !(url.hostname === 'nhpcindia.com' || url.hostname.endsWith('.nhpcindia.com'))) continue;
    if (seen.has(url.href)) continue;
    seen.add(url.href);

    notices.push({
      title,
      url: url.href,
      postedAt: parseIndianDate(clean(block.match(/<small[^>]*>([\s\S]*?)<\/small>/i)?.[1])),
    });
  }
  return notices;
}

/** @type {Provider} */
export default {
  id: 'nhpc',

  detect(entry) {
    if (entry?.provider === 'nhpc' || entry?.provider === 'nhpc-notices') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/nhpcindia\.com/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const now = Number(ctx?.now || entry?.now) || Date.now();

    const html = await fetchTextWithRetry(ctx, LIST_URL, {
      timeoutMs: 30_000,
      headers: { 'User-Agent': DEFAULT_USER_AGENT, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
    });

    const jobs = [];
    for (const notice of parseNhpcNotices(html)) {
      if (jobs.length >= limit) break;
      if (!isGovOpen({ postedAt: notice.postedAt }, now)) continue;

      const location = findCity(notice.title);
      const descLines = [
        notice.title,
        `Organization: ${COMPANY}`,
        notice.postedAt !== undefined && `Notice Date: ${formatDate(notice.postedAt)}`,
        `Official Notice (PDF): ${notice.url}`,
      ].filter(Boolean);

      jobs.push({
        id: `nhpc-${createHash('sha256').update(notice.url).digest('hex').slice(0, 16)}`,
        title: notice.title,
        url: notice.url,
        company: COMPANY,
        location: location === 'India' ? 'India' : `${location}, India`,
        country_code: 'IN',
        postedAt: notice.postedAt,
        description: descLines.join('\n'),
      });
    }
    return jobs;
  },
};
