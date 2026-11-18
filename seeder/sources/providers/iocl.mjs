// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Indian Oil Corporation Limited (IOCL) - Maharatna central PSU.
// Listing: https://iocl.com/latest-job-opening (server-rendered HTML, no XHR).
// Structure: one <div class="download"> block per notice group. The first <a> is the
//   group title (strong text, sometimes wrapping a PDF link); the other <a> elements are
//   its child links: detailed advertisement, apply window, vacancies, syllabus, formats.
// Dates come from link text: "[End Date - DD/MM/YYYY]" (apply window), "open from X to Y",
//   "Last date ... is 11th August 2025", "closes on ...", and "[DD/MM/YYYY]" on the advertisement.
// Metadata and links only: PDFs and link text are never fetched or copied, and apply/login
//   portals (ibpsreg, apps.indianoil.in) are never used as the notice link.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen, isNotAnOpening } from './_india-gov.mjs';

const SITE = 'https://iocl.com';
const LIST_URL = `${SITE}/latest-job-opening`;
const COMPANY = 'Indian Oil Corporation Limited (IOCL)';
const DEFAULT_MAX_NOTICES = 50;

const DATE = String.raw`(\d{1,2}[-./]\d{1,2}[-./]\d{4}|\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9}\s+\d{4})`;
// Child links that are not about this notice's own window: claim forms, call letters, formats, results.
const OTHER_LINK_RE = /travel\s+reimbursement|call\s+letter|admission|formats?\b|undertaking|certificate|corrigendum|scorecard|shortlist|selected|syllabus|physical\s+fitness|medical\s+examination|declaration|mock\s+test/i;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** "14/08/2026", "11th August 2025" -> UTC-midnight epoch ms, else undefined. */
const toDate = (s) => parseIndianDate(String(s ?? '').replace(/(\d)(st|nd|rd|th)\b/i, '$1'));

/** A link on the IOCL site itself (not a login/apply portal), absolute, or undefined. */
function noticeUrl(href) {
  if (!href) return undefined;
  try {
    const u = new URL(decodeEntities(href).trim(), SITE);
    return u.origin === SITE && !/login/i.test(u.pathname) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Parses the IOCL latest-job-openings page into notice groups. Exported for testing.
 * Groups that read as results/shortlists are dropped; groups with no usable date are
 * kept with no dates so isOpen can drop them. Duplicate notice URLs are kept once.
 * @param {string} html
 */
export function parseIoclNotices(html) {
  if (typeof html !== 'string' || !html) return [];
  const start = html.indexOf('Latest Job Openings</h1>');
  if (start < 0) return [];
  const footer = html.indexOf('<footer', start);
  const region = html.slice(start, footer > start ? footer : undefined);

  const blockStarts = [...region.matchAll(/<div class="download">/g)].map((m) => m.index ?? 0);
  const notices = [];
  const seen = new Set();

  blockStarts.forEach((from, i) => {
    const block = region.slice(from, blockStarts[i + 1] ?? region.length);
    const anchors = [...block.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map((m) => ({
      text: clean(m[2]),
      href: m[1].match(/\bhref=["']([^"']+)["']/i)?.[1],
    }));
    const [head, ...kids] = anchors;
    if (!head?.text || isNotAnOpening(head.text)) return;

    let postedAt;
    let closingAt;
    const closes = [];
    for (const kid of kids) {
      if (OTHER_LINK_RE.test(kid.text)) continue;
      if (postedAt === undefined && /advertis|notification/i.test(kid.text)) {
        postedAt = toDate(kid.text.match(new RegExp(String.raw`\[\s*${DATE}\s*\]`))?.[1]);
      }
      if (!/apply|last\s+date|closes\s+on|open\s+from/i.test(kid.text)) continue;
      for (const m of kid.text.matchAll(new RegExp(String.raw`(?:end\s*date\s*[-–:]\s*|open\s+from\s+\S+\s+to\s+|closes\s+on\s+|last\s+date[^.\[\]]{0,90}?\bis\s+|last\s+date[^.\[\]]{0,40}?\bon\s+|last\s+date\s*[-–:]\s*)${DATE}`, 'gi'))) {
        const d = toDate(m[1]);
        if (d !== undefined) closes.push(d);
      }
      if (postedAt === undefined) postedAt = toDate(kid.text.match(new RegExp(String.raw`start\s*date\s*[-–:]\s*${DATE}`, 'i'))?.[1]);
    }
    if (closes.length) closingAt = Math.max(...closes);

    const url = [...kids.filter((k) => /advertis|notification/i.test(k.text)), head, ...kids]
      .map((a) => noticeUrl(a.href))
      .find(Boolean)
      ?? `${LIST_URL}#${head.text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)}`;
    if (seen.has(url)) return;
    seen.add(url);

    notices.push({ title: head.text, url, postedAt, closingAt });
  });

  return notices;
}

/** @param {ReturnType<typeof parseIoclNotices>[number]} n */
function toJob(n) {
  const description = [
    n.title,
    `Organization: ${COMPANY}`,
    n.postedAt !== undefined && `Notice Date: ${formatDate(n.postedAt)}`,
    n.closingAt !== undefined && `Application Window Closes: ${formatDate(n.closingAt)}`,
    `Official Notice: ${n.url}`,
  ].filter(Boolean).join('\n');

  return {
    title: n.title,
    url: n.url,
    company: COMPANY,
    location: 'India',
    country_code: 'IN',
    postedAt: n.postedAt,
    closingAt: n.closingAt,
    description,
  };
}

/** @type {Provider} */
export default {
  id: 'iocl',

  detect(entry) {
    if (entry?.provider === 'iocl') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/^https:\/\/(?:www\.)?iocl\.com\b/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || DEFAULT_MAX_NOTICES);
    const now = Number(entry?.now || ctx?.now || Date.now());

    const html = await fetchTextWithRetry(ctx, LIST_URL, { timeoutMs: 30_000 });

    return parseIoclNotices(html)
      .filter((n) => isOpen(n, now))
      .slice(0, maxNotices)
      .map(toJob);
  },
};
