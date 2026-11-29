// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Hindustan Petroleum Corporation Limited (HPCL) — Maharatna oil PSU.
//
// Endpoint: https://www.hindustanpetroleum.com/job-openings
// Robots.txt: 200, `User-agent: *` Allow: /.
// Structure: server-rendered accordion. Each `.card` is one recruitment campaign (`.btn-link > span`
// heading) with its documents as <li><a title=... href=PDF>. The "Loading..." overlay is cosmetic:
// the full list is in the static HTML, so no browser is needed.
// The campaigns "Documents" and "Job Updates Form" are not notices and are skipped.
// Closing dates are read from the campaign text ("... till 1500 hrs on 20th July 2026").
// No posting date is published, so a campaign with no closing date is open while listed (_gov-expiry.mjs).
// The apply portal (jobs.hpcl.co.in) is never requested; its link is only quoted in the description.

import { createHash } from 'node:crypto';
import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, findCity } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';

const SITE = 'https://www.hindustanpetroleum.com';
const LIST_URL = `${SITE}/job-openings`;
const COMPANY = 'Hindustan Petroleum Corporation Limited (HPCL)';
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Not notices: the document library and the job-update form.
const NON_NOTICE_RE = /^(?:documents|job updates form)\b/i;
// Campaign headings that say nothing about the post; the advertisement's own title is used instead.
const GENERIC_HEADING_RE = /^recruitment$/i;

// "20th July 2026" / "1 July 2026" -> parseIndianDate form.
const ordinal = (s) => String(s).replace(/(\d)(?:st|nd|rd|th)\b/i, '$1');
const DATE_PHRASE = String.raw`(\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+,?\s+\d{4})`;
const CLOSING_RE = new RegExp(String.raw`\btill\s+(?:\d{3,4}\s*hrs\s+on\s+)?${DATE_PHRASE}`, 'i');
const OPENING_RE = new RegExp(String.raw`\bfrom\s+(?:\d{3,4}\s*hrs\s+on\s+)?${DATE_PHRASE}`, 'i');

/**
 * Parses the HPCL openings accordion into one notice per campaign. Exported for testing.
 * @param {string} html
 */
export function parseHpclNotices(html) {
  if (typeof html !== 'string' || !html) return [];
  const notices = [];
  const seen = new Set();

  for (const card of html.split(/<div class="card"[^>]*>/).slice(1)) {
    const heading = clean(card.match(/class="btn btn-link[^"]*"[^>]*>\s*<span>([\s\S]*?)<\/span>/i)?.[1]);
    if (!heading || NON_NOTICE_RE.test(heading)) continue;

    const links = [...card.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({
      href: decodeEntities(m[1]).trim(),
      attrTitle: clean(m[0].match(/\btitle="([^"]*)"/i)?.[1]),
      text: clean(m[2]),
    }));

    // The advertisement: a PDF whose label or title says advertisement / advt / engagement.
    const advert = links.find((l) => /\.pdf(?:$|\?)/i.test(l.href) && /advertis|advt|engagement/i.test(`${l.text} ${l.attrTitle}`))
      ?? links.find((l) => /\.pdf(?:$|\?)/i.test(l.href));

    let url = `${LIST_URL}#${encodeURIComponent(heading.slice(0, 50))}`;
    if (advert) {
      try {
        const abs = new URL(advert.href, LIST_URL);
        if (abs.protocol === 'https:' && abs.hostname === 'www.hindustanpetroleum.com') url = abs.href;
      } catch {
        // keep the campaign anchor
      }
    }
    if (seen.has(url)) continue;
    seen.add(url);

    const plain = clean(card);
    const titleFromAdvert = advert?.attrTitle.replace(/\s*[–-]\s*(?:english|hindi)\s+advt\.?$/i, '').trim();
    const title = GENERIC_HEADING_RE.test(heading) && titleFromAdvert ? titleFromAdvert : heading;

    const closing = plain.match(CLOSING_RE)?.[1];
    const opening = plain.match(OPENING_RE)?.[1];
    const applyLink = links.find((l) => /click here to apply/i.test(l.text) && /^https:\/\//i.test(l.href))?.href;

    notices.push({
      title,
      url,
      postedAt: opening ? parseIndianDate(ordinal(opening)) : undefined,
      closingAt: closing ? parseIndianDate(ordinal(closing)) : undefined,
      applyLink,
      location: findCity(title),
    });
  }
  return notices;
}

/** @type {Provider} */
export default {
  id: 'hpcl',

  detect(entry) {
    if (entry?.provider === 'hpcl' || entry?.provider === 'hpcl-job-openings') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/hindustanpetroleum\.com/i.test(careersUrl)) return { url: LIST_URL };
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
    for (const notice of parseHpclNotices(html)) {
      if (jobs.length >= limit) break;
      if (!isGovOpen({ postedAt: notice.postedAt, closingAt: notice.closingAt }, now)) continue;

      const location = notice.location;
      const descLines = [
        notice.title,
        `Organization: ${COMPANY}`,
        notice.postedAt !== undefined && `Opening Date: ${formatDate(notice.postedAt)}`,
        notice.closingAt !== undefined && `Closing Date: ${formatDate(notice.closingAt)}`,
        `Official Advertisement: ${notice.url}`,
        notice.applyLink && `Online Application: ${notice.applyLink}`,
      ].filter(Boolean);

      jobs.push({
        id: `hpcl-${createHash('sha256').update(notice.url).digest('hex').slice(0, 16)}`,
        title: notice.title,
        url: notice.url,
        company: COMPANY,
        location: location === 'India' ? 'India' : `${location}, India`,
        country_code: 'IN',
        postedAt: notice.postedAt,
        closingAt: notice.closingAt,
        description: descLines.join('\n'),
      });
    }
    return jobs;
  },
};
