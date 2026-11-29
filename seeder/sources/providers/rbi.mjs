// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Reserve Bank of India (RBI) - current vacancies (Engagements / Recruitment notices).
// Listing: https://opportunities.rbi.org.in/scripts/vacancies.aspx
// Structure: one <table class="tablebg">. A date row (td.tableheader, "Nov 02, 2026") is
// followed by notice rows (td.link2 > a href="bs_viewcontent.aspx?Id=N"). The listing has
// no closing dates, so the expiry rule is "open while listed" (see _gov-expiry.mjs).
// Metadata and links only: notice pages and PDFs are never fetched or stored.
//
// Transport: the site's bot defence serves a CAPTCHA to headless Chrome. This provider
// launches its own Chrome (NOT the shared browser-service, no stealth plugin, no spoofed
// headers, no CAPTCHA solving), headed (headless:false) by default:
//  - no DISPLAY (a server): starts Xvfb on a free display for this run and stops it after.
//    If Xvfb is not installed, it logs and returns zero jobs.
//  - RBI_HEADLESS=1 runs headless instead (no Xvfb).
// If a CAPTCHA appears the provider returns zero jobs and logs why. It never tries to pass it.
// One page load per run; ctx is not used.

import { existsSync } from 'fs';
import { spawn } from 'child_process';
import path from 'path';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, findCity } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';

const SITE = 'https://opportunities.rbi.org.in';
const LIST_URL = `${SITE}/scripts/vacancies.aspx`;
const COMPANY = 'Reserve Bank of India';
const CHROME_PATH = '/usr/bin/google-chrome';
const WAIT_MS = 60_000;
const POLL_MS = 2_000;
// Chromium flags as sniff.mjs and Docker need them. They are not stealth flags.
const CHROME_ARGS = ['--no-sandbox', '--disable-dev-shm-usage'];
const XVFB_SCREEN = '1366x900x24';

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** A CAPTCHA page: the answer box plus the prompt. Exported for testing. */
export function isCaptchaPage(html) {
  return typeof html === 'string' && /name=["']answer["']/i.test(html) && /What code is in the image/i.test(html);
}

/**
 * Parses the RBI vacancies table. Exported for testing.
 * A notice before any date row gets no postedAt, so isGovOpen keeps it while listed.
 * Duplicate notice URLs are kept once.
 * @param {string} html
 */
export function parseRbiVacancies(html) {
  if (typeof html !== 'string' || !html) return [];
  const table = html.match(/<table\b[^>]*class="tablebg"[^>]*>([\s\S]*?)<\/table>/i)?.[1];
  if (!table) return [];
  const notices = [];
  const seen = new Set();
  let postedAt;

  for (const [, row] of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const dateCell = row.match(/<td\b[^>]*class="tableheader"[^>]*>([\s\S]*?)<\/td>/i)?.[1];
    if (dateCell !== undefined) {
      postedAt = parseIndianDate(clean(dateCell));
      continue;
    }
    const cell = row.match(/<td\b[^>]*class="link2"[^>]*>([\s\S]*?)<\/td>/i)?.[1];
    const link = cell?.match(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    const title = clean(link?.[2]);
    if (!link || !title) continue;

    let url;
    try {
      url = new URL(decodeEntities(link[1]).trim(), LIST_URL);
    } catch {
      continue;
    }
    if (url.origin !== SITE || !/\/bs_viewcontent\.aspx$/i.test(url.pathname) || !url.searchParams.get('Id')) continue;
    if (seen.has(url.href)) continue;
    seen.add(url.href);

    notices.push({ title, url: url.href, postedAt });
  }
  return notices;
}

/** Location: a known city in the title, else the last short comma segment, else India. */
function locationOf(title) {
  const city = findCity(title);
  if (city !== 'India') return city;
  const tail = title.split(',').pop()?.trim() ?? '';
  return tail && tail !== title && tail.split(/\s+/).length <= 3 ? tail : 'India';
}

/** @param {ReturnType<typeof parseRbiVacancies>[number]} n */
function toJob(n) {
  const description = [
    n.title,
    `Organization: ${COMPANY}`,
    n.postedAt !== undefined && `Notice Date: ${formatDate(n.postedAt)}`,
    `Official Notice: ${n.url}`,
  ].filter(Boolean).join('\n');

  return {
    title: n.title,
    url: n.url,
    company: COMPANY,
    location: locationOf(n.title),
    country_code: 'IN',
    postedAt: n.postedAt,
    description,
  };
}

/** RBI_HEADLESS=1|true|yes runs headless. Default: headed. */
export const isHeadless = () => /^(1|true|yes)$/i.test(process.env.RBI_HEADLESS || '');

/** First free X display number from :99 up (no lock file, no socket). */
export function pickDisplayNumber({ exists = existsSync, from = 99, to = 150 } = {}) {
  for (let n = from; n <= to; n++) {
    if (!exists(`/tmp/.X${n}-lock`) && !exists(`/tmp/.X11-unix/X${n}`)) return n;
  }
  throw new Error(`rbi: no free X display number in :${from}-:${to}`);
}

/** Path of `bin` on PATH, or null. */
export function findOnPath(bin, { env = process.env, exists = existsSync } = {}) {
  return (env.PATH || '').split(path.delimiter).filter(Boolean)
    .map((dir) => path.join(dir, bin)).find((p) => exists(p)) ?? null;
}

/**
 * Starts Xvfb on a free display and waits for its socket. Returns { display, stop }, or
 * null when the Xvfb binary is not installed. Throws if it starts but does not come up.
 * @returns {Promise<{ display: string, stop: () => void } | null>}
 */
export async function startXvfb({
  spawnFn = spawn,
  findBin = (bin) => findOnPath(bin),
  exists = existsSync,
  num,
  readyMs = 5_000,
  pollMs = 100,
} = {}) {
  if (!findBin('Xvfb')) return null;
  const n = num ?? pickDisplayNumber({ exists });
  const proc = spawnFn('Xvfb', [`:${n}`, '-screen', '0', XVFB_SCREEN], { stdio: 'ignore' });
  let exited = false;
  proc.on?.('exit', () => { exited = true; });
  proc.on?.('error', () => { exited = true; });
  const stop = () => { try { proc.kill('SIGTERM'); } catch {} };
  const deadline = Date.now() + readyMs;
  while (!exists(`/tmp/.X11-unix/X${n}`)) {
    if (exited || Date.now() > deadline) {
      stop();
      throw new Error(`rbi: Xvfb :${n} did not start`);
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return { display: `:${n}`, stop };
}

/**
 * Launches Chrome. Tries the bundled Chromium, then channel 'chrome', then
 * /usr/bin/google-chrome (the same order as sniff.mjs). Playwright is imported here.
 */
export async function launchChrome({ headless, env, args = CHROME_ARGS, importPlaywright = () => import('playwright') } = {}) {
  const { chromium } = await importPlaywright();
  const base = { headless, env, args };
  const attempts = [{}, { channel: 'chrome' }];
  if (existsSync(CHROME_PATH)) attempts.push({ executablePath: CHROME_PATH });
  let lastErr;
  for (const extra of attempts) {
    try {
      return await chromium.launch({ ...base, ...extra });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

/**
 * Opens the listing in one Chrome page and waits for the table or a CAPTCHA.
 * Xvfb (no DISPLAY, headed) and the browser are always closed in `finally`.
 * Returns state 'no-display' (Xvfb missing) without launching anything.
 * @returns {Promise<{ state: 'listing' | 'captcha' | 'timeout' | 'no-display', html: string }>}
 */
export async function loadRbiPage({ headless = isHeadless(), deps = {} } = {}) {
  const {
    startXvfb: startX = startXvfb,
    launch = launchChrome,
    waitMs = WAIT_MS,
    pollMs = POLL_MS,
  } = deps;
  let xvfb = null;
  let browser = null;
  try {
    let env = process.env;
    if (!headless && !process.env.DISPLAY) {
      xvfb = await startX();
      if (!xvfb) return { state: 'no-display', html: '' };
      env = { ...process.env, DISPLAY: xvfb.display };
    }
    browser = await launch({ headless, env, args: CHROME_ARGS });
    const context = await browser.newContext({ locale: 'en-IN', timezoneId: 'Asia/Kolkata', viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();
    await page.goto(LIST_URL, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      const s = await page.evaluate(() => ({
        rows: document.querySelectorAll('table.tablebg td.link2 a').length,
        captcha: !!document.querySelector('input[name="answer"]'),
      })).catch(() => ({ rows: 0, captcha: false }));
      if (s.rows > 0) return { state: 'listing', html: await page.content() };
      if (s.captcha) return { state: 'captcha', html: await page.content() };
      await page.waitForTimeout(pollMs);
    }
    return { state: 'timeout', html: await page.content() };
  } finally {
    await browser?.close().catch(() => {});
    xvfb?.stop();
  }
}

/** @type {Provider} */
export default {
  id: 'rbi',

  detect(entry) {
    if (entry?.provider === 'rbi') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/^https:\/\/opportunities\.rbi\.org\.in\/scripts\/vacancies\.aspx/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  /**
   * @param {any} entry
   * @param {{ loadPage?: () => Promise<{state: string, html: string}> }} [ctx] loadPage is injected by tests only
   */
  async fetch(entry, ctx) {
    const now = Number(entry?.now || Date.now());
    const { state, html } = await (ctx?.loadPage ?? loadRbiPage)();

    if (state === 'no-display') {
      console.warn('rbi: no DISPLAY and Xvfb is not installed (apt: xvfb); returning 0 jobs. Set RBI_HEADLESS=1 to run headless.');
      return [];
    }
    if (state === 'captcha' || isCaptchaPage(html)) {
      console.warn('rbi: CAPTCHA shown by the site; returning 0 jobs. The provider does not solve challenges.');
      return [];
    }
    if (state === 'timeout') {
      throw new Error(`rbi: vacancy table did not render within ${WAIT_MS / 1000}s (no table, no CAPTCHA)`);
    }
    const notices = parseRbiVacancies(html);
    if (notices.length === 0) {
      throw new Error('rbi: listing rendered but no vacancy rows matched table.tablebg td.link2; page shape may have changed');
    }
    const jobs = notices.map(toJob).filter((j) => isGovOpen(j, now));
    console.warn(`rbi: ${jobs.length} open of ${notices.length} listed notices`);
    return jobs;
  },
};
