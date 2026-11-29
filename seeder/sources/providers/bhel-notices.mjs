// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Bharat Heavy Electricals Limited (BHEL) — Navratna PSU (heavy electrical equipment).
//
// Endpoint: https://careers.bhel.in/index.jsp (robots.txt 404, allowed).
// The root "/" redirects client-side; index.jsp is served directly.
// Structure: one static HTML page. Each opening starts with an arrow image
// followed by its heading in <b>, then PDF links (Detailed Advertisement etc.).
// The page has no posting or closing dates, so the expiry rule is "open while
// listed" (see _gov-expiry.mjs). The "Apply Online" links go to digialm
// login pages and are never used. Commented-out blocks are old sections and are ignored.

import { createHash } from 'node:crypto';
import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { findCity } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';

const LIST_URL = 'https://careers.bhel.in/index.jsp';
const OWN_HOST = new URL(LIST_URL).hostname;
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Listed, but not openings. Matched against the start of the heading only.
const NON_OPENING_RE = /\b(?:results?|shortlist\w*|list\s+of|interviews?|call\s+letters?|admit\s+cards?|answer\s+keys?|cut-?offs?|scores?|corrigendum|addendum|cancell?ed|cancell?ation|syllabus|technical\s+test|computer\s+based\s+test)\b/i;
// Same idea for the PDF file name, where separators are "_" or "-" (\b does not split on "_").
const FILE_NON_OPENING_RE = /selected|shortlist|results?|list[\s_-]+of|admit|interview|corrigendum|cut-?off|answer[\s_-]?key/i;
// What an opening looks like in its heading.
const OPENING_RE = /\b(?:advt|advertisement|recruitment|engagement|notification|vacanc(?:y|ies)|invit(?:es|ation)|applications?|walk-?in|hiring|empanel\w*|requirement|selection\s+for)\b/i;

/**
 * Parses the BHEL careers index into notice objects (one per arrow-headed opening).
 * Exported for testing.
 * @param {string} html
 */
export function parseBhelNotices(html) {
  if (!html || typeof html !== 'string') return [];
  const live = html.replace(/<!--[\s\S]*?-->/g, '');
  const notices = [];
  const seen = new Set();

  for (const raw of live.split(/<img\s+src="arrow3\.gif"[^>]*>/i).slice(1)) {
    // A new <table> starts the next section (Formats etc.), so an opening ends there.
    const block = raw.split(/<table\b/i)[0];
    const heading = clean(block.match(/<b>([\s\S]*?)<\/b>/i)?.[1]).replace(/\s*:$/, '').trim();
    if (!heading || NON_OPENING_RE.test(heading.slice(0, 60)) || !OPENING_RE.test(heading)) continue;

    const pdfHref = [...block.matchAll(/href=["']([^"']+\.pdf[^"']*)["']/gi)].map((m) => m[1]).find(Boolean);
    // Some headings link to a result list; the file name gives it away.
    if (pdfHref && FILE_NON_OPENING_RE.test(pdfHref)) continue;
    // Own-host PDFs only; an external or portal link falls back to the listing.
    let url;
    try {
      const u = pdfHref ? new URL(decodeEntities(pdfHref).trim(), LIST_URL) : undefined;
      if (u && u.hostname === OWN_HOST && !/login/i.test(u.pathname)) url = u.href;
    } catch {
      url = undefined;
    }
    url ??= `${LIST_URL}?notice=${createHash('sha256').update(heading).digest('hex').slice(0, 12)}`;
    if (seen.has(url)) continue;
    seen.add(url);

    notices.push({
      id: `bhel-${createHash('sha256').update(url).digest('hex').slice(0, 16)}`,
      title: heading,
      url,
      text: clean(block),
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'bhel-notices',

  detect(entry) {
    if (entry?.provider === 'bhel-notices' || entry?.provider === 'bhel') return { url: LIST_URL };
    const careersUrl = String(entry?.careers_url || entry?.url || '');
    if (/careers\.bhel\.in/i.test(careersUrl)) return { url: LIST_URL };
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

    const open = parseBhelNotices(html).filter((n) => isGovOpen(n, now));

    return open.slice(0, limit).map((n) => {
      const company = entry?.name || 'Bharat Heavy Electricals Limited (BHEL)';
      const description = [
        n.title,
        `Organization: ${company}`,
        `Official listing: ${LIST_URL}`,
        n.url.endsWith('.pdf') && `Official Notice PDF: ${n.url}`,
        `\nNotice:\n${n.text.slice(0, 2000)}`,
      ].filter(Boolean).join('\n');

      return {
        id: n.id,
        title: n.title,
        url: n.url,
        company,
        location: findCity(n.text),
        country_code: 'IN',
        description,
      };
    });
  },
};
