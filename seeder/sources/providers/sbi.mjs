// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// State Bank of India recruitment (CRPD: SCO, PO, JA adverts) —
// tracked_companies: (one employer). Fixed host, so reachable only by an
// explicit `provider: sbi`.
//
// sbi.bank.in/web/careers/current-openings is one server-rendered page with an
// accordion per advertisement (CRPD/SCO/2026-27/30, ...): a generic heading
// ("ENGAGEMENT OF SPECIALIST CADRE OFFICERS ON CONTRACT BASIS"), "LAST DATE TO
// APPLY", the advert PDF and an "Apply online" link to recruitment.sbi.bank.in.
// Most items are past adverts kept for their results; only those whose last
// date has not passed are returned.
//
// The heading rarely names the post, so for each open advert the provider
// reads its public apply landing page (recruitment.sbi.bank.in/<advt>/apply,
// no login), which lists every post with its registration window, and emits
// one row per post. Row URL = the advert PDF with `post=<id>` appended — the
// PDF is the full advert for every post in it, and the extra query parameter
// (ignored by the server, verified 2026-10-18) keeps posts of one advert
// distinct for dedup. If the apply page is unavailable the advert itself
// becomes one row. Tech-relevant posts only unless `all_posts: true`.
//
// robots.txt on both hosts allows everything (sbi.bank.in: `Disallow:`;
// recruitment.sbi.bank.in: none), checked 2026-10-18.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, isOpen, formatDate, filterTech } from './_india-gov.mjs';

const SITE = 'https://sbi.bank.in';
const LIST_URL = `${SITE}/web/careers/current-openings`;
const APPLY_RE = /^https:\/\/recruitment\.sbi\.bank\.in\/[a-z0-9-]+\/apply\/?$/i;
const DETAIL_DELAY_MS = 2000;
const MAX_ADVERTS = 30; // apply pages read per run; SBI rarely has more than 5 open

const text = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const attr = (tag, name) => decodeEntities(tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'))?.[1] ?? '').trim();

function sbiUrl(href) {
  try {
    const u = new URL(decodeEntities(href).trim(), SITE);
    return u.protocol === 'https:' && u.hostname === 'sbi.bank.in' ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * Every advertisement on the current-openings page. Exported for tests.
 * @param {string} html
 * @returns {{ advtNo: string, heading: string, postedAt?: number, closingAt?: number, pdfUrl: string | null, applyUrl: string | null }[]}
 */
export function parseSbiAdverts(html) {
  if (typeof html !== 'string' || !html.trim()) return [];
  const items = html.split(/<div class="accordion lateral/i).slice(1);
  if (!items.length) {
    if (/id="jobLinks"|current-openings/i.test(html)) return [];
    throw new Error('sbi: no advertisement accordions on current-openings — page layout changed');
  }
  const adverts = [];
  for (const item of items) {
    const advtNo = attr(item, 'data-articleid').replace(/^\d+\.\s*/, '');
    const [head, content = ''] = item.split(/accordion-content/i);
    const firstP = head.match(/<p>([\s\S]*?)<\/p>/i)?.[1] ?? '';
    const heading = text(firstP.replace(/<span\b[^>]*>[\s\S]*?<\/span>/gi, ''));
    if (!advtNo || !heading) continue;
    const regWindow = text(firstP).match(/from\s+(\d{1,2}\.\d{1,2}\.\d{4})/i);
    const closing = text(head).match(/LAST DATE TO APPLY\s*:\s*(\d{1,2}[-.]\d{1,2}[-.]\d{4})/i);

    // The advert PDF: the "DOWNLOAD ADVERTISEMENT" entry, its English link when there are two.
    const advLi = content.match(/<li\b[^>]*>(?:(?!<\/li>)[\s\S])*?ADVERTISEMENT[\s\S]*?<\/li>/i)?.[0] ?? '';
    const links = [...advLi.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
    const pdf = links.find(([, , label]) => /english/i.test(label)) ?? links[0];
    const applyHref = [...content.matchAll(/\bhref="([^"]+)"/gi)].map(([, h]) => decodeEntities(h).trim()).find((h) => APPLY_RE.test(h));

    adverts.push({
      advtNo,
      heading,
      postedAt: parseIndianDate(regWindow?.[1]),
      closingAt: parseIndianDate(closing?.[1]),
      pdfUrl: pdf ? sbiUrl(pdf[1]) : null,
      applyUrl: applyHref ?? null,
    });
  }
  return adverts;
}

/**
 * Posts listed on a recruitment.sbi.bank.in apply landing page. Exported for tests.
 * @param {string} html
 * @returns {{ id: string, name: string, postedAt?: number, closingAt?: number }[]}
 */
export function parseSbiPosts(html) {
  const posts = [];
  const seen = new Set();
  for (const [tag] of String(html ?? '').matchAll(/<a\b[^>]*\bdata-id="\d+"[^>]*>/gi)) {
    const id = attr(tag, 'data-id');
    const name = attr(tag, 'data-name').replace(/\s+/g, ' ');
    if (!/^\d+$/.test(id) || !name || seen.has(id)) continue;
    seen.add(id);
    posts.push({
      id,
      name,
      postedAt: parseIndianDate(attr(tag, 'data-registration-start')),
      closingAt: parseIndianDate(attr(tag, 'data-registration-end')),
    });
  }
  return posts;
}

function advertRow(advert, company) {
  const url = advert.pdfUrl ?? advert.applyUrl;
  if (!url) return null;
  return {
    title: `${advert.heading} (Advt. No. ${advert.advtNo})`,
    url,
    company,
    location: 'India',
    postedAt: advert.postedAt,
    closingAt: advert.closingAt,
    description: describe(advert, advert.heading, advert.postedAt, advert.closingAt),
  };
}

function describe(advert, post, from, to) {
  return [
    `${post}.`,
    post !== advert.heading && `${advert.heading}.`,
    `Advertisement No. ${advert.advtNo}.`,
    from !== undefined && `Online registration from ${formatDate(from)}.`,
    to !== undefined && `Last date ${formatDate(to)}.`,
    advert.applyUrl && `Apply: ${advert.applyUrl}`,
  ].filter(Boolean).join(' ');
}

/** @type {Provider} */
export default {
  id: 'sbi',

  detect(entry) {
    return entry?.provider === 'sbi' ? { url: LIST_URL } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'State Bank of India';
    const probing = Number(ctx?.maxPages) > 0;
    const now = Date.now();
    const open = parseSbiAdverts(await fetchTextWithRetry(ctx, LIST_URL, { redirect: 'error', timeoutMs: 30_000 }))
      .filter((a) => a.closingAt !== undefined && isOpen(a, now));

    const jobs = [];
    let detailed = 0;
    for (const advert of open) {
      let posts = [];
      if (advert.applyUrl && !probing && detailed < MAX_ADVERTS) {
        detailed++;
        await sleep(DETAIL_DELAY_MS, ctx);
        try {
          posts = parseSbiPosts(await fetchTextWithRetry(ctx, advert.applyUrl, { redirect: 'error', timeoutMs: 30_000 }));
        } catch (err) {
          console.warn(`sbi: apply page for ${advert.advtNo} unavailable (${err.message}) — keeping the advert as one row`);
        }
      }
      if (!posts.length) {
        const row = advertRow(advert, company);
        if (row) jobs.push(row);
        continue;
      }
      const base = advert.pdfUrl ?? advert.applyUrl;
      for (const post of posts) {
        const closingAt = post.closingAt ?? advert.closingAt;
        const postedAt = post.postedAt ?? advert.postedAt;
        if (!isOpen({ closingAt, postedAt }, now)) continue;
        jobs.push({
          title: `${post.name} (Advt. No. ${advert.advtNo})`,
          url: `${base}${base.includes('?') ? '&' : '?'}post=${post.id}`,
          company,
          location: 'India',
          postedAt,
          closingAt,
          description: describe(advert, post.name, postedAt, closingAt),
        });
      }
    }
    return filterTech('sbi', entry, jobs);
  },
};
