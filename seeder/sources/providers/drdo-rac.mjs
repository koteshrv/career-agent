// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// DRDO - Recruitment and Assessment Centre (RAC), rac.gov.in.
// Listing: https://rac.gov.in/index.php?lang=en&id=0 (server-rendered HTML, plain HTTP).
// Only the "Ongoing Recruitment Opportunities in DRDO" section is read. Each advertisement is
//   a card: <h3> with two advtHeading spans (title, advertisement number), an "Advertisement"
//   PDF link, and "Closing date:" plus an optional "Extended Form Submission date:".
// The "Recently Completed Advertisements" section is closed and is not read.
// Metadata and links only: the PDF is linked, never fetched or copied. robots.txt answers 403
//   (unavailable under RFC 9309, so allowed); the site has no automation clause.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen } from './_india-gov.mjs';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';

const SITE = 'https://rac.gov.in';
const LIST_URL = `${SITE}/index.php?lang=en&id=0`;
const COMPANY = 'Defence Research and Development Organisation (DRDO)';
const AGENCY = 'Recruitment and Assessment Centre (RAC)';
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Parses the ongoing advertisements on the RAC home page. Exported for testing.
 * The window closes on the later of "Closing date" and "Extended Form Submission date".
 * A card with no closing date gets no closingAt, so isOpen drops it.
 * @param {string} html
 */
export function parseRacNotices(html) {
  if (typeof html !== 'string' || !html) return [];
  const from = html.indexOf('Ongoing Recruitment Opportunities');
  if (from < 0) return [];
  const to = html.indexOf('</section>', from);
  const section = html.slice(from, to > from ? to : undefined);

  const notices = [];
  const seen = new Set();

  for (const card of section.split(/(?=<h3\b)/i).slice(1)) {
    const header = card.match(/^<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1] ?? '';
    const spans = [...header.matchAll(/<span\b[^>]*advtHeading[^>]*>([\s\S]*?)<\/span>/gi)].map((m) => clean(m[1]));
    const number = spans.find((s) => /^\d+$/.test(s));
    const name = spans.find((s) => s && !/^\d+$/.test(s));
    if (!number || !name) continue;

    const pdfHref = [...card.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
      .find(([, , text]) => clean(text).toLowerCase() === 'advertisement')?.[1];
    let url;
    try {
      url = new URL(decodeEntities(pdfHref ?? '').trim(), LIST_URL);
    } catch {
      continue;
    }
    if (url.origin !== SITE) continue;
    if (seen.has(url.href)) continue;
    seen.add(url.href);

    const closing = parseIndianDate(clean(card.match(/class="closingDate"[^>]*>\s*Closing date:\s*<\/span>\s*([^<(]+)/i)?.[1]));
    const extended = parseIndianDate(clean(card.match(/Extended Form Submission date:\s*<\/span>\s*([^<(]+)/i)?.[1]));
    const dates = [closing, extended].filter((d) => d !== undefined);
    const closingAt = dates.length ? Math.max(...dates) : undefined;

    notices.push({ name, number, url: url.href, closingAt });
  }

  return notices;
}

/** @param {ReturnType<typeof parseRacNotices>[number]} n */
function toJob(n) {
  const title = `${n.name} (Advertisement No. ${n.number})`;
  const description = [
    title,
    `Organization: ${COMPANY}`,
    `Recruitment Agency: ${AGENCY}`,
    n.closingAt !== undefined && `Application Window Closes: ${formatDate(n.closingAt)}`,
    `Official Advertisement: ${n.url}`,
  ].filter(Boolean).join('\n');

  return {
    title,
    url: n.url,
    company: COMPANY,
    location: 'India',
    country_code: 'IN',
    closingAt: n.closingAt,
    description,
  };
}

/** @type {Provider} */
export default {
  id: 'drdo-rac',

  detect(entry) {
    if (entry?.provider === 'drdo-rac') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/^https:\/\/(?:www\.)?rac\.gov\.in\b/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || DEFAULT_MAX_NOTICES);
    const now = Number(entry?.now || ctx?.now || Date.now());

    const html = await fetchTextWithRetry(ctx, LIST_URL, {
      timeoutMs: 30_000,
      headers: { 'User-Agent': DEFAULT_USER_AGENT },
    });

    return parseRacNotices(html)
      .filter((n) => isOpen({ closingAt: n.closingAt }, now))
      .slice(0, maxNotices)
      .map(toJob);
  },
};
