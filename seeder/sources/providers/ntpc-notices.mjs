// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// NTPC Limited — Maharatna central PSU (power generation).
//
// Endpoint: https://careers.ntpc.co.in/recruitment/ (robots.txt 404, allowed).
// Structure: server-rendered <li> cards. Each card holds the notice text in <h5>,
// "Advt No. NN/YY", optional "End dt:" (ISO) and "Posting date :" (ISO).
// Notice PDFs sit behind pdf_viewer.php tokens that change on every page load,
// so the job url is the listing with the advertisement number as a query key
// (stable across runs). The card's Apply button points at login.php and is
// never used.

import { createHash } from 'node:crypto';
import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { findCity, formatDate } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';

const LIST_URL = 'https://careers.ntpc.co.in/recruitment/';
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Listed, but not openings: results, shortlists, test/interview notices, call letters, corrigenda.
// Matched against the start of the title only, where the notice type is named.
const NON_OPENING_RE = /\b(?:results?|shortlist\w*|list\s+of|interviews?|call\s+letters?|admit\s+cards?|answer\s+keys?|cut-?offs?|scores?|corrigendum|addendum|cancell?ed|cancell?ation|postpone(?:d|ment)?|technical\s+test|computer\s+based\s+test|cbt|online\s+test|document\s+verification|offer\s+of\s+appointment|syllabus)\b/i;
// What an opening looks like in its title.
const OPENING_RE = /\b(?:advt|advertisement|recruitment|engagement|notification|vacanc(?:y|ies)|invit(?:es|ation)|applications?|walk-?in|hiring|empanel\w*|requirement|selection\s+for)\b/i;

/** `2026-11-27` → UTC midnight epoch ms, or undefined. */
function isoToUtc(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? '').trim());
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  return new Date(ms).getUTCDate() === d ? ms : undefined;
}

/**
 * Parses the NTPC recruitment listing into notice objects (one per card).
 * Exported for testing.
 * @param {string} html
 */
export function parseNtpcNotices(html) {
  if (!html || typeof html !== 'string') return [];
  const notices = [];
  const seen = new Set();

  const cardRe = /<li>\s*<div class="d-flex m-b20">([\s\S]*?)Posting date\s*:\s*<\/b>\s*([^<]*?)\s*<\/span>/g;
  for (const [, body, postedRaw] of html.matchAll(cardRe)) {
    const full = clean(body.match(/<h5[^>]*>([\s\S]*?)<\/h5>/i)?.[1]);
    // Title is the first sentence; "Advt. 13/26" and "23.11.2026." stay intact.
    const title = full.split(/\.\s+(?=[A-Z][a-z])/)[0].replace(/\.$/, '').trim();
    if (!title || NON_OPENING_RE.test(title.slice(0, 60)) || !OPENING_RE.test(title)) continue;

    const text = clean(body);
    const advt = text.match(/\bAdvt\.?\s*(?:No\.?\s*)?(\d{1,3}\/\d{2,4})/i)?.[1];
    const postedAt = isoToUtc(postedRaw);
    const closingAt = isoToUtc(text.match(/\bEnd dt:\s*(\d{4}-\d{2}-\d{2})/i)?.[1]);

    const key = advt ? advt.replace('/', '-') : undefined;
    const url = key
      ? `${LIST_URL}?advt=${key}`
      : `${LIST_URL}?notice=${createHash('sha256').update(`${title}|${postedRaw}`).digest('hex').slice(0, 12)}`;
    if (seen.has(url)) continue;
    seen.add(url);

    notices.push({
      id: `ntpc-${createHash('sha256').update(url).digest('hex').slice(0, 16)}`,
      title,
      url,
      advt,
      postedAt,
      closingAt,
      text: full,
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'ntpc-notices',

  detect(entry) {
    if (entry?.provider === 'ntpc-notices' || entry?.provider === 'ntpc') return { url: LIST_URL };
    const careersUrl = String(entry?.careers_url || entry?.url || '');
    if (/careers\.ntpc\.co\.in/i.test(careersUrl)) return { url: LIST_URL };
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

    const open = parseNtpcNotices(html).filter((n) => isGovOpen(n, now));

    return open.slice(0, limit).map((n) => {
      const company = entry?.name || 'NTPC Limited';
      const description = [
        n.title,
        `Organization: ${company}`,
        n.advt && `Advt. No.: ${n.advt}`,
        n.postedAt !== undefined && `Posted: ${formatDate(n.postedAt)}`,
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
