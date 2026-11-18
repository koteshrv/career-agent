// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Oil and Natural Gas Corporation (ONGC) — Maharatna central PSU (upstream oil and gas).
//
// Endpoint: https://ongcindia.com/web/eng/career/recruitment-notice (robots.txt: Disallow empty, all allowed).
// Structure: Liferay asset-publisher page. The full notice list is embedded in
// accordion groups. Each item is a <li class="list-group-item"> with an <a> to
// either a PDF (/documents/...) or a detail page (/web/eng/detail?assetEntry=...),
// the notice title, and a posting date ("2 Nov, 2026"). Listings have no closing
// dates, so the expiry rule is open-while-listed, capped at 6 months from posting.
// Detail pages are not fetched: the detail URL is the job link when no PDF is linked.

import { createHash } from 'node:crypto';
import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, findCity } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';

const SITE = 'https://ongcindia.com';
const LIST_URL = `${SITE}/web/eng/career/recruitment-notice`;
const OWN_HOST = new URL(SITE).hostname;
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Listed, but not openings: call letters, admit cards, results, corrigenda, addenda.
// Matched against the start of the title only, where the notice type is named.
const NON_OPENING_RE = /\b(?:results?|shortlist\w*|list\s+of|interviews?|call\s+letters?|admit\s+cards?|answer\s+keys?|cut-?offs?|scores?|corrigendum|addendum|cancell?ed|cancell?ation|syllabus|technical\s+test|computer\s+based\s+test|cbt|sports\s+scholarship|down\s*load|upload\w*|live\s+link)\b/i;
// Unambiguous wherever they appear in the title ("... - Down load Interview Call Letter").
const NOT_OPENING_ANYWHERE_RE = /\b(?:call\s+letters?|admit\s+cards?|down\s*load|upload\w*)\b/i;
// What an opening looks like in its title.
const OPENING_RE = /\b(?:advt|advertisement|recruitment|engagement|engaging|notification|vacanc(?:y|ies)|invit(?:es|ation)|applications?|walk-?in|hiring|empanel\w*|requirement|opportunit\w*|call\s+for)\b/i;

/**
 * Parses the ONGC recruitment-notice listing into notice objects (one per list item).
 * Exported for testing.
 * @param {string} html
 */
export function parseOngcNotices(html) {
  if (!html || typeof html !== 'string') return [];
  const notices = [];
  const seen = new Set();

  for (const [, item] of html.matchAll(/<li class="list-group-item">([\s\S]*?)<\/li>/g)) {
    const title = clean(item.match(/<(?:span|p) class="list-group-title">([\s\S]*?)<\/(?:span|p)>/i)?.[1]);
    if (!title || NON_OPENING_RE.test(title.slice(0, 60)) || NOT_OPENING_ANYWHERE_RE.test(title) || !OPENING_RE.test(title)) continue;

    // Own-host links only. Old items link to third-party apply portals and login pages, which are never job links.
    const href = decodeEntities(item.match(/<a\b[^>]*\bhref=\s*"?([^"\s>]+)"?/i)?.[1] ?? '').trim();
    let url;
    try {
      const u = new URL(href, SITE);
      if (u.hostname === OWN_HOST && !/login/i.test(u.pathname + u.search)) url = u.href;
    } catch {
      url = undefined;
    }
    url ??= `${LIST_URL}?notice=${createHash('sha256').update(title).digest('hex').slice(0, 12)}`;
    if (seen.has(url)) continue;
    seen.add(url);

    const postedAt = parseIndianDate(clean(item.match(/<p class="list-group-subtitle[^"]*">([\s\S]*?)<\/p>/i)?.[1]));

    notices.push({
      id: `ongc-${createHash('sha256').update(url).digest('hex').slice(0, 16)}`,
      title,
      url,
      postedAt,
      isPdf: /\.pdf(?:\/|$|\?)/i.test(href),
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'ongc-notices',

  detect(entry) {
    if (entry?.provider === 'ongc-notices' || entry?.provider === 'ongc') return { url: LIST_URL };
    const careersUrl = String(entry?.careers_url || entry?.url || '');
    if (/ongcindia\.com\/web\/eng\/career\/recruitment-notice/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const now = Number(entry?.now || ctx?.now || Date.now());

    const html = await fetchTextWithRetry(ctx, LIST_URL, {
      timeoutMs: 30_000,
      redirect: 'error',
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    const open = parseOngcNotices(html).filter((n) => isGovOpen(n, now));

    return open.slice(0, limit).map((n) => {
      const company = entry?.name || 'Oil and Natural Gas Corporation (ONGC)';
      const description = [
        n.title,
        `Organization: ${company}`,
        n.postedAt !== undefined && `Posted: ${formatDate(n.postedAt)}`,
        `Official listing: ${LIST_URL}`,
        n.isPdf ? `Official Notice PDF: ${n.url}` : `Notice page: ${n.url}`,
      ].filter(Boolean).join('\n');

      return {
        id: n.id,
        title: n.title,
        url: n.url,
        company,
        location: findCity(n.title),
        country_code: 'IN',
        postedAt: n.postedAt,
        description,
      };
    });
  },
};
