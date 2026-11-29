// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Uttarakhand Public Service Commission (UKPSC), Government of Uttarakhand.
//
// Source: the homepage announcement feed, https://psc.uk.gov.in/ (ukpsc.gov.in and ukpsc.uk.gov.in do not resolve).
// Robots.txt: 404 (Allowed). One request per run.
//
// Why not the recruitment table (/candidate-corner/recruitment)? Its Advertisement Name and Title
// columns are empty, the PDF names are numeric, and the PDFs are Kruti Dev encoded. Nothing in it says
// whether a row is an advertisement, a result, or an objection window. The homepage feed carries the
// real English titles and a category label per item, dated "DD-MM-YYYY":
//   <li><a href="https://psc.uk.gov.in/candidate-corner/recruitment">
//     <span class="announcement-date">06-11-2026</span>
//     Uttarakhand Combined State (Civil) Lower Subordinate Service Examination- 2026-- Notification, Advertisement and Online Application
//     <span class="under-section">( Recruitment )</span></a></li>
//
// Feed items link to shared category pages, not to each notice. The job URL therefore adds a
// "#notice/<hash>" fragment: fingerprint.py keeps fragments that contain "/", so each notice stays
// its own job. The fragment is never fetched.
//
// Keep rule (conservative): category "Recruitment" or "Recruitment Notification", the title has
// "--Notification" or "--Advertisement" as its first document (not "Detailed Notification regarding
// exam fee", not "Link for Download Online Application Form", not "Office Memo"), and no result, answer key,
// admit card, objection, interview, cancellation, disqualification, correction, panel or memo wording.
// Expiry: the feed has no closing date, so isGovOpen applies the posted-date rule (6 months).

import { createHash } from 'node:crypto';
import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';
import { DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const SITE = 'https://psc.uk.gov.in';
const FEED_URL = `${SITE}/`;
const DEFAULT_MAX_NOTICES = 50;
const ORG = 'Uttarakhand Public Service Commission (UKPSC)';
const LOCATION = 'Haridwar, Uttarakhand, India';
const OPENING_CATEGORIES = new Set(['recruitment', 'recruitment notification']);

// Title wording that marks a notice as something other than an opening.
const NON_OPENING_RE = /\b(?:result\w*|answer\s+keys?|admit\s+cards?|objection\w*|interview\w*|disqualified|candidature|cancel\w*|selection|cut\s+off|marks|shorthand|provisional|corrigendum|correction\w*|memo|representation|panel)\b/i;
// The first document after the "--" separator is the advertisement itself.
const OPENING_RE = /--\s*(?:notification|advertisement)\b/i;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Parses the UKPSC homepage announcement feed into dated, categorised notices.
 * Exported for testing.
 * @param {string} html
 */
export function parseUkpscNotices(html) {
  if (!html || typeof html !== 'string') return [];
  const notices = [];
  const seen = new Set();

  for (const m of html.matchAll(/<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const body = m[2].replace(/<!--[\s\S]*?-->/g, '');
    const dateText = body.match(/<span class="announcement-date">\s*(\d{2}-\d{2}-\d{4})\s*<\/span>/i)?.[1];
    const category = clean(body.match(/<span class="under-section">\(([\s\S]*?)\)<\/span>/i)?.[1]);
    if (!dateText || !OPENING_CATEGORIES.has(category.toLowerCase())) continue;

    const title = clean(body.replace(/<span class="announcement-date">[\s\S]*?<\/span>/i, '').replace(/<span class="under-section">[\s\S]*?<\/span>/i, ''));
    if (!title || !OPENING_RE.test(title) || NON_OPENING_RE.test(title)) continue;

    let url;
    try {
      url = new URL(decodeEntities(m[1]).trim(), SITE);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || url.hostname !== 'psc.uk.gov.in') continue;

    const postedAt = parseIndianDate(dateText);
    const key = `${dateText}|${title}`;
    if (seen.has(key)) continue;
    seen.add(key);

    notices.push({ title, category, postedAt, url: `${url.href}#notice/${createHash('sha256').update(key).digest('hex').slice(0, 16)}` });
  }
  return notices;
}

/** @type {Provider} */
export default {
  id: 'ukpsc',

  detect(entry) {
    if (entry?.provider === 'ukpsc' || entry?.provider === 'ukpsc-notices') return { url: FEED_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/psc\.uk\.gov\.in/i.test(careersUrl) || /ukpsc\.gov\.in/i.test(careersUrl)) return { url: FEED_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const now = Number(entry?.now || ctx?.now || Date.now());

    const html = await fetchTextWithRetry(ctx, FEED_URL, {
      timeoutMs: 30_000,
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    const open = parseUkpscNotices(html).filter((n) => isGovOpen({ postedAt: n.postedAt }, now));
    return open.slice(0, maxNotices).map((n) => ({
      title: n.title,
      url: n.url,
      company: ORG,
      location: LOCATION,
      country_code: 'IN',
      postedAt: n.postedAt,
      description: [
        n.title,
        `Organization: ${ORG}`,
        `Notice Date: ${formatDate(n.postedAt)}`,
        `Official listing: ${SITE}/candidate-corner/recruitment`,
      ].join('\n'),
    }));
  },
};
