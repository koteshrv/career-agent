// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// GAIL (India) Limited — Navratna PSU (natural gas).
//
// Endpoint: https://www.gailonline.com/Vacancies.html (robots.txt 404, allowed).
// The project user agent gets 406 from this host; a browser-like UA and Accept
// header get GAIL's own page with no redirect. (A headless browser visit to the
// same URL was seen redirecting to iocl.com, which is a different company; the
// fetch below refuses any body that is not GAIL's own page.)
// Structure: the cards are in a JS object `careerData`, with a `current` tab
// (openings, and an archive back to 2017) and a `shortlisted` tab (results, skipped).
// Each card: <h3> title, "ADVERTISEMENT NO.", "Post Date:" and sometimes
// "Last Date:" (dd.mm.yyyy), plus PDF links. The "Apply Now" button goes to a
// gailebank login page and is never used.

import { createHash } from 'node:crypto';
import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, findCity } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';
import { BROWSER_LIKE_USER_AGENT } from '../user-agent.mjs';

const LIST_URL = 'https://www.gailonline.com/Vacancies.html';
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Listed, but not openings: results, shortlists, admit cards, interview and call notices, corrigenda.
// Matched against the start of the title only, where the notice type is named.
const NON_OPENING_RE = /\b(?:results?|shortlist\w*|list\s+of|interviews?|call\s+letters?|admit\s+cards?|answer\s+keys?|cut-?offs?|scores?|corrigendum|addendum|cancell?ed|cancell?ation|syllabus|technical\s+test|computer\s+based\s+test|cbt|mock\s+test|exam\s+date)\b/i;
// What an opening looks like in its title.
const OPENING_RE = /\b(?:advt|advertisement|recruitment|engagement|engaging|notification|vacanc(?:y|ies)|invit(?:es|ation)|applications?|walk-?in|hiring|empanel\w*|requirement|opportunit\w*|selection\s+for|executive\s+trainee)\b/i;
// Login and apply pages: never a job link.
const LOGIN_HREF_RE = /gailebank|er_login|login/i;
const OWN_HOST = new URL(LIST_URL).hostname;

const safeUrl = (href) => {
  try {
    return new URL(href, LIST_URL);
  } catch {
    return null;
  }
};

/**
 * Parses the GAIL Vacancies page's `current` tab into notice objects (one per card).
 * Exported for testing.
 * @param {string} html
 */
export function parseGailNotices(html) {
  if (!html || typeof html !== 'string') return [];
  const start = html.indexOf('const careerData = {');
  if (start < 0) return [];
  const from = html.indexOf('current:', start);
  if (from < 0) return [];
  const to = html.indexOf('shortlisted:', from);
  const block = html.slice(from, to > from ? to : undefined);

  const notices = [];
  const seen = new Set();

  for (const card of block.split('<div class="vacancy-card">').slice(1)) {
    const title = clean(card.match(/<h3>([\s\S]*?)<\/h3>/i)?.[1]);
    if (!title || NON_OPENING_RE.test(title.slice(0, 60)) || !OPENING_RE.test(title)) continue;

    // Own-host links only: apply and exam portals (gailebank, digialm) are never job links.
    const links = [...card.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["']/gi)]
      .map((m) => decodeEntities(m[1]).trim())
      .filter((h) => h && !h.startsWith('javascript:') && !LOGIN_HREF_RE.test(h));
    const own = links.map((h) => safeUrl(h)).filter((u) => u && u.hostname === OWN_HOST);
    const picked = own.find((u) => /\.pdf(?:\?|$)/i.test(u.pathname)) ?? own[0];
    const url = picked?.href ?? `${LIST_URL}?notice=${createHash('sha256').update(title).digest('hex').slice(0, 12)}`;
    if (seen.has(url)) continue;
    seen.add(url);

    const dateOf = (label) => {
      const raw = card.match(new RegExp(`${label}:</strong>\\s*([^<]*)`, 'i'))?.[1] ?? '';
      const m = raw.match(/\d{1,2}[./-]\d{1,2}[./-]\d{4}/);
      return m ? parseIndianDate(m[0]) : undefined;
    };
    const advt = clean(card.match(/ADVERTISEMENT NO\.?\s*:?\s*(?:<\/strong>)?\s*:?\s*([^<]+)/i)?.[1]);

    notices.push({
      id: `gail-${createHash('sha256').update(url).digest('hex').slice(0, 16)}`,
      title,
      url,
      advt,
      postedAt: dateOf('Post Date'),
      closingAt: dateOf('Last Date'),
      text: clean(card),
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'gail-notices',

  detect(entry) {
    if (entry?.provider === 'gail-notices' || entry?.provider === 'gail') return { url: LIST_URL };
    const careersUrl = String(entry?.careers_url || entry?.url || '');
    if (/gailonline\.com/i.test(careersUrl)) return { url: LIST_URL };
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
        'User-Agent': BROWSER_LIKE_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });

    // Refuse anything that is not GAIL's own page, so another company's listing never lands as GAIL jobs.
    if (!/<title>[^<]*GAIL[^<]*<\/title>/i.test(html)) {
      throw new Error("gail-notices: Vacancies.html did not return GAIL's own page (title check failed)");
    }

    const open = parseGailNotices(html).filter((n) => isGovOpen(n, now));

    return open.slice(0, limit).map((n) => {
      const company = entry?.name || 'GAIL (India) Limited';
      const description = [
        n.title,
        `Organization: ${company}`,
        n.advt && `Advertisement No.: ${n.advt}`,
        n.postedAt !== undefined && `Post Date: ${formatDate(n.postedAt)}`,
        n.closingAt !== undefined && `Closing Date: ${formatDate(n.closingAt)}`,
        `Official listing: ${LIST_URL}`,
        `\nNotice:\n${n.text.slice(0, 2000)}`,
      ].filter(Boolean).join('\n');

      return {
        id: n.id,
        title: n.title,
        url: n.url,
        company,
        location: findCity(n.text),
        country_code: 'IN',
        postedAt: n.postedAt,
        closingAt: n.closingAt,
        description,
      };
    });
  },
};
