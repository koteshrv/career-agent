// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// National Career Service (NCS), Directorate General of Employment, Ministry of Labour & Employment.
// Listing: https://ncs.gov.in/job-listing?isGovernmentJob=true (Angular SPA).
// The search call is POST https://api.ncs.gov.in/api/v1/job-posts/search?page=N&size=20. Its request
// body and its response are encrypted by the page's own script, so the call cannot be replayed from
// Node. Instead plain headless Chrome (system /usr/bin/google-chrome, no stealth) drives the site's
// own navigation: home page -> "Jobs in Government sector" link -> the page's own search calls run
// (page 0, 1, 2 ... as the list is scrolled) and the cards it renders are read from the DOM.
// Metadata and links only. The cards have no closing date and no per-job link, so isGovOpen applies
// (listed = open, 6-month cap from the relative "N days ago" date) and the link is the listing with
// a query key (url-key drops fragments). No login, no captcha: a login or challenge stops the run.

import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { findCity, formatDate } from './_india-gov.mjs';
import { isGovOpen, DAY_MS } from './_gov-expiry.mjs';

const HOME_URL = 'https://ncs.gov.in/';
const LIST_URL = 'https://ncs.gov.in/job-listing?isGovernmentJob=true';
const DEFAULT_MAX_NOTICES = 50;
const GAP_MS = 2000;
const MAX_SCROLL_ROUNDS = 12;
const CHROME_PATH = process.env.CHROME_PATH || '/usr/bin/google-chrome';

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const UNIT_MS = { minute: 60_000, hour: 3_600_000, day: DAY_MS, week: 7 * DAY_MS, month: 30 * DAY_MS, year: 365 * DAY_MS };

/**
 * Runs in the page. One record per job card: the card's own fields, read from the rendered DOM.
 * Self-contained: it is serialised by Playwright and must not close over anything.
 */
function extractCards() {
  const out = [];
  for (const h of document.querySelectorAll('h6.job-title')) {
    const card = h.closest('.card');
    if (!card) continue;
    const spans = [...card.querySelectorAll('.location span')];
    const field = (icon) => {
      const s = spans.find((x) => x.querySelector(`.${icon}`));
      return s ? s.textContent.replace(/\s+/g, ' ').trim() : '';
    };
    out.push({
      title: h.textContent.replace(/\s+/g, ' ').trim(),
      employer: field('bi-buildings-fill'),
      experience: field('bi-briefcase-fill'),
      description: (card.querySelector('div.primary-skill-list')?.textContent || '').replace(/\s+/g, ' ').trim(),
      text: card.textContent.replace(/\s+/g, ' ').trim(),
    });
  }
  return out;
}

/**
 * Opens NCS in plain headless Chrome and returns the job cards of "Jobs in Government sector"
 * after the page's own search calls have rendered them. Exported for the live check only.
 * @returns {Promise<Array<{title: string, employer: string, experience: string, description: string, text: string}>>}
 */
export async function renderNcsListing() {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ ...(existsSync(CHROME_PATH) ? { executablePath: CHROME_PATH } : {}), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
    await page.goto(HOME_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    // The site's own fraud-warning notice opens on every visit; dismiss it with its close button.
    await page.locator('#myModal button[aria-label="Close"]').first().click({ timeout: 3000 }).catch(() => {});
    const firstSearch = page.waitForResponse((r) => r.url().includes('/api/v1/job-posts/search') && r.request().method() === 'POST', { timeout: 60_000 });
    firstSearch.catch(() => {});
    await page.locator('a[href="/job-listing?isGovernmentJob=true"]:visible').first().click({ timeout: 20_000 });
    await firstSearch;

    let last = -1;
    let stable = 0;
    for (let round = 0; round < MAX_SCROLL_ROUNDS && stable < 2; round++) {
      await page.waitForTimeout(GAP_MS);
      const count = await page.locator('h6.job-title').count();
      if (count === last) stable++;
      else { stable = 0; last = count; }
      // The list loads the next page when scrolled to its end (infinite scroll, same search call).
      await page.evaluate(() => {
        window.scrollTo(0, document.body.scrollHeight);
        for (const e of document.querySelectorAll('*')) {
          if (e.scrollHeight > e.clientHeight + 50 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) e.scrollTop = e.scrollHeight;
        }
      });
    }
    return await page.evaluate(extractCards);
  } finally {
    await browser.close();
  }
}

/**
 * "N days ago" (or hours/weeks/...) -> epoch ms; undefined when the card has no such date.
 * @param {string} text
 * @param {number} now
 */
function postedFrom(text, now) {
  // No leading or trailing \b: the card text runs words together ("discipline12 days ago98 applicants").
  const m = text.match(/(\d+|\ban?\b|\bone\b)\s*(minute|hour|day|week|month|year)s?\s*ago|\b(today|just now)\b/i);
  if (!m) return undefined;
  if (m[3]) return now;
  const n = /^an?$|^one$/i.test(m[1]) ? 1 : Number(m[1]);
  return now - n * UNIT_MS[m[2].toLowerCase()];
}

/**
 * Turns rendered NCS cards into job objects. Exported for testing.
 * A card without an employer is skipped (the employer is the required attribution).
 * Identity: sha1 of employer, title, experience, salary and the card's description snippet,
 * because NCS exposes no job id in the DOM. The per-day counters ("N applicants") are left out.
 * @param {Array<{title?: string, employer?: string, experience?: string, description?: string, text?: string}>} cards
 * @param {number} now
 */
export function parseNcsCards(cards, now) {
  if (!Array.isArray(cards)) throw new Error('ncs: listing cards are not an array');
  const jobs = [];
  const seen = new Set();

  for (const c of cards) {
    const title = clean(c?.title);
    const employer = clean(c?.employer);
    if (!title || !employer) continue;
    const experience = clean(c?.experience);
    const description = clean(c?.description);
    const text = clean(c?.text);
    const salary = text.match(/₹[\d.,\s]+(?:-\s*₹[\d.,\s]+)?\s*(?:LPA|per\s+\w+)?/i)?.[0].trim() ?? '';
    const jobType = text.match(/\b(FULL_TIME|PART_TIME|CONTRACT|INTERNSHIP|TEMPORARY)\b/)?.[1]?.replace('_', ' ') ?? '';

    const id = createHash('sha1').update([employer, title, experience, salary, description].join('|')).digest('hex').slice(0, 16);
    if (seen.has(id)) continue;
    seen.add(id);

    const postedAt = postedFrom(text, now);
    const job = {
      title,
      url: `${LIST_URL}&ncsJobKey=${id}`,
      company: employer,
      location: findCity(`${title} ${description}`),
      country_code: 'IN',
      postedAt,
      closingAt: undefined,
      description: [
        title,
        `Organization: ${employer}`,
        experience && `Experience: ${experience}`,
        jobType && `Job Type: ${jobType}`,
        salary && `Salary: ${salary}`,
        postedAt !== undefined && `Posted: about ${formatDate(postedAt)} (from the relative "N days ago" label)`,
        description && `\nSummary:\n${description}`,
        `Listing: ${LIST_URL}`,
      ].filter(Boolean).join('\n'),
    };
    if (isGovOpen(job, now)) jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'ncs',

  detect(entry) {
    if (entry?.provider === 'ncs') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/^https:\/\/(?:www\.)?ncs\.gov\.in\b/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const now = Number(entry?.now || ctx?.now || Date.now());
    const maxNotices = Number(entry?.max_notices || DEFAULT_MAX_NOTICES);
    const cards = await (ctx?.renderCards ?? renderNcsListing)();
    return parseNcsCards(cards, now).slice(0, maxNotices);
  },
};
