// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// ISRO (Indian Space Research Organisation) recruitment notices —
// tracked_companies: (one employer, every ISRO centre). Fixed host, so it is
// reachable only by an explicit `provider: isro`.
//
// www.isro.gov.in/ViewAllOpportunities.html is a static table of every advert
// across the centres (ICRB, VSSC, URSC, SAC, ...), newest first: centre, post,
// advertisement number, opening date, last date, and a button whose onclick
// opens the advert's own page. No pagination. The table keeps
// years of closed adverts, so only still-open ones are returned (last date not
// passed, or no last date and opened within the last 60 days), and only
// tech-relevant posts unless the entry sets `all_posts: true`.
//
// Deadline extensions are announced only as notices on Careers.html ("The last
// date of submission ... is revised to 24.10.2026"); a second request reads
// them and moves the last date (skipped while probing; a failure keeps the
// table's dates). The list carries no description beyond the post text; the
// advert page is left for the JD fetcher.
//
// No robots.txt on the host (404), checked 2026-10-18.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, isOpen, findCity, formatDate, filterTech } from './_india-gov.mjs';

const BASE_URL = 'https://www.isro.gov.in/';
const LIST_URL = `${BASE_URL}ViewAllOpportunities.html`;
// The careers landing page carries the notices, including deadline
// extensions that the table never picks up.
const NOTICES_URL = `${BASE_URL}Careers.html`;
const NOTICE_DELAY_MS = 2000;

// Centre → city, for the cells that name the centre but not the town.
// North Eastern before Space Applications: "North Eastern Space Applications Centre".
const CENTRE_CITIES = [
  ['north eastern', 'Shillong'], ['ne-sac', 'Shillong'], ['vikram sarabhai', 'Thiruvananthapuram'],
  ['indian institute of space science', 'Thiruvananthapuram'], ['space applications centre', 'Ahmedabad'],
  ['remote sensing', 'Hyderabad'], ['u r rao', 'Bengaluru'], ['telemetry', 'Bengaluru'],
  ['human space flight', 'Bengaluru'], ['department of space', 'Bengaluru'], ['centralised recruitment', 'Bengaluru'],
  ['newspace', 'Bengaluru'], ['indian national space promotion', 'Ahmedabad'], ['atmospheric research', 'Gadanki'],
  ['master control', 'Hassan'], ['propulsion complex', 'Mahendragiri'],
];

const cellText = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const cell = (row, cls) => cellText(row.match(new RegExp(`<td class="${cls}"[^>]*>([\\s\\S]*?)</td>`, 'i'))?.[1]);

function centreCity(centre) {
  const city = findCity(centre);
  if (city !== 'India') return city;
  const low = centre.toLowerCase();
  return CENTRE_CITIES.find(([needle]) => low.includes(needle))?.[1] ?? 'India';
}

// The advert link: an onclick `window.location.href='X.html'` (or a plain
// href), resolved against the site and kept only when it stays on it.
function advertUrl(row) {
  const raw = row.match(/window\.location\.href\s*=\s*'([^']+)'/)?.[1] ?? row.match(/<a\b[^>]*\bhref="([^"#][^"]*)"/i)?.[1];
  if (!raw) return null;
  try {
    const u = new URL(decodeEntities(raw).trim(), BASE_URL);
    return u.protocol === 'https:' && u.hostname === 'www.isro.gov.in' ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * Every advert row in the table, open or not. Exported for tests.
 * @param {string} html
 * @param {string} company
 */
export function parseIsroTable(html, company) {
  if (typeof html !== 'string' || !html.trim()) return [];
  const body = html.match(/<tbody class="list">([\s\S]*?)<\/tbody>/i)?.[1];
  if (body === undefined) throw new Error('isro: no <tbody class="list"> on ViewAllOpportunities.html — page layout changed');
  const jobs = [];
  for (const [, row] of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const post = cell(row, 'post').replace(/[.\s]+$/, '');
    const url = advertUrl(row);
    if (!post || !url) continue;
    const advNo = cell(row, 'advNo');
    const centre = cell(row, 'location');
    const postedAt = parseIndianDate(cell(row, 'openDate'));
    const closingAt = parseIndianDate(cell(row, 'closeDate'));
    const description = [
      `${centre ? `${centre}: ` : ''}${post}.`,
      advNo && `Advertisement No. ${advNo}.`,
      postedAt !== undefined && `Opened ${formatDate(postedAt)}.`,
      closingAt !== undefined && `Last date of submission ${formatDate(closingAt)}.`,
    ].filter(Boolean).join(' ');
    jobs.push({
      title: advNo ? `${post} (Advt. No. ${advNo})` : post,
      url,
      company,
      location: centreCity(centre),
      postedAt,
      closingAt,
      description,
    });
  }
  return jobs;
}

const EXTENSION_RE = /last date (?:of|for) (?:submission|online application|application|registration)[^.]*?(?:revised|extended)\D{0,40}?(\d{1,2}[./-]\d{1,2}[./-]\d{4})/i;

/**
 * Deadline extensions announced on Careers.html, as advert URL → new last
 * date. Exported for tests.
 * @param {string} html
 * @returns {Map<string, number>}
 */
export function parseIsroExtensions(html) {
  const out = new Map();
  for (const [, cellHtml] of String(html ?? '').matchAll(/<td class="news">([\s\S]*?)<\/td>/gi)) {
    const url = advertUrl(cellHtml);
    const date = parseIndianDate(cellText(cellHtml).match(EXTENSION_RE)?.[1]);
    if (url && date !== undefined && !(out.get(url) > date)) out.set(url, date);
  }
  return out;
}

/** @type {Provider} */
export default {
  id: 'isro',

  detect(entry) {
    return entry?.provider === 'isro' ? { url: LIST_URL } : null;
  },

  async fetch(entry, ctx) {
    const html = await fetchTextWithRetry(ctx, LIST_URL, { redirect: 'error', timeoutMs: 30_000 });
    const rows = parseIsroTable(html, entry.name || 'ISRO');

    // Extensions are a nicety: a probe skips them, and a failed fetch keeps the table's dates.
    if (!(Number(ctx?.maxPages) > 0)) {
      try {
        await sleep(NOTICE_DELAY_MS, ctx);
        const extended = parseIsroExtensions(await fetchTextWithRetry(ctx, NOTICES_URL, { redirect: 'error', timeoutMs: 30_000 }));
        for (const job of rows) {
          const date = extended.get(job.url);
          if (date !== undefined && (job.closingAt === undefined || date > job.closingAt)) {
            job.closingAt = date;
            job.description += ` Last date extended to ${formatDate(date)}.`;
          }
        }
      } catch (err) {
        console.warn(`isro: Careers.html notices unavailable (${err.message}) — using the table's last dates`);
      }
    }

    const now = Date.now();
    const seen = new Set();
    const open = rows.filter((j) => isOpen(j, now) && !seen.has(j.url) && seen.add(j.url));
    // The post text alone decides: the centre name ("... Systems Centre") is not a role.
    return filterTech('isro', entry, open, (j) => j.title);
  },
};
