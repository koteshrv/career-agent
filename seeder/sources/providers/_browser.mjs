// Browser transport for providers. Files prefixed with _ are never loaded as
// providers.
//
// makeBrowserCtx() returns the same ctx shape as makeHttpCtx() in _http.mjs,
// but every request is a fetch() made INSIDE a real Chromium page that has
// first loaded the careers site. Some boards sit behind a WAF (Cloudflare,
// Akamai, Incapsula) that answers a browser and refuses a bare HTTP client;
// for those, any provider written against ctx works unchanged over this
// transport. Opt in per entry with `"transport": "browser"` — bridge.mjs then
// builds this ctx instead of the HTTP one. It costs a browser launch per
// company, so keep it for boards that need it.
//
// Public pages only: no login, no form submission, no clicks. Requests are
// same-site calls the page itself is allowed to make (cross-origin calls obey
// the site's CORS policy, exactly as its own scripts do).

import { existsSync } from 'fs';
import { chromium } from 'playwright-extra';
import stealth from 'puppeteer-extra-plugin-stealth';
import { BROWSER_LIKE_USER_AGENT } from '../user-agent.mjs';

chromium.use(stealth());

const DEFAULT_TIMEOUT_MS = 30_000;
const SETTLE_MS = 3_000; // lets a WAF's in-page check finish before the first call

/** Runs in the page. Returns plain data only (a Response can't cross the bridge). */
async function inPageFetch({ url, method, headers, body, redirect, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method, headers, body, redirect, credentials: 'include', signal: controller.signal });
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      headers: [...res.headers.entries()],
      text: await res.text(),
    };
  } catch (err) {
    return { error: String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {string} startUrl - Page to load first; its origin is where requests run from.
 * @returns {Promise<{ ctx: object, close: () => Promise<void> }>}
 */
export async function makeBrowserCtx(startUrl) {
  if (!/^https:\/\//i.test(String(startUrl || ''))) {
    throw new Error('browser transport needs an https careers_url (or browser_url) to load first');
  }
  // A system Chromium (CHROMIUM_PATH, or Debian's /usr/bin/chromium as in the
  // seeder image) wins; otherwise Playwright's bundled Chromium, then the
  // system Chrome when neither is installed.
  const executablePath = process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
  const launchOpts = { headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  const browser = await chromium.launch(launchOpts).catch(() => chromium.launch({ ...launchOpts, channel: 'chrome' }));
  let page;
  let landing;
  try {
    const context = await browser.newContext({ userAgent: BROWSER_LIKE_USER_AGENT, viewport: { width: 1366, height: 900 } });
    page = await context.newPage();
    const res = await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    landing = { status: res?.status() ?? null, url: page.url() };
    await page.waitForTimeout(SETTLE_MS);
  } catch (err) {
    await browser.close();
    throw err;
  }

  async function request(url, { timeoutMs = DEFAULT_TIMEOUT_MS, headers = {}, method = 'GET', body = null, redirect = 'error' } = {}) {
    // The browser owns these; setting them from script is refused or ignored.
    const safeHeaders = Object.fromEntries(Object.entries(headers)
      .filter(([k]) => !/^(user-agent|origin|referer|cookie|host|accept-encoding)$/i.test(k)));
    const res = await page.evaluate(inPageFetch, { url, method, headers: safeHeaders, body, redirect, timeoutMs });
    if (res.error) throw new Error(`browser fetch failed for ${url}: ${res.error}`);
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`);
      const header = (name) => res.headers.find(([k]) => k === name)?.[1] ?? null;
      Object.assign(err, { status: res.status, body: res.text, retryAfter: header('retry-after'), location: header('location') });
      throw err;
    }
    return res;
  }

  const ctx = {
    transport: 'browser',
    // How the start page answered, so a provider can tell a block (403, a login) from a board.
    landing,
    // Runs `fn(arg)` in the loaded page, for a provider that calls the page's own scripts
    // (successfactors-classic.mjs and its DWR proxy). Plain data in and out.
    evaluate: (fn, arg) => page.evaluate(fn, arg),
    fetchText: async (url, opts) => (await request(url, opts)).text,
    fetchJson: async (url, opts) => JSON.parse((await request(url, opts)).text),
    fetchResponse: async (url, opts) => {
      const res = await request(url, opts);
      return new Response(res.text, { status: res.status, headers: res.headers });
    },
  };
  return { ctx, close: () => browser.close() };
}
