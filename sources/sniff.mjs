// sources/sniff.mjs
// Dev tool for writing a new provider: loads a careers page in headless
// Chromium and prints every JSON/XML API response it makes, so the listing
// endpoint can be found without opening DevTools. Not used at runtime.
// Usage: node sources/sniff.mjs <url> [--wait ms] [--click "css selector"] [--all]
import { existsSync } from 'fs';
import { chromium } from 'playwright';
import { BROWSER_LIKE_USER_AGENT } from './user-agent.mjs';

const args = process.argv.slice(2);
const url = args.find(a => /^https?:/.test(a));
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
if (!url) { console.error('usage: node sources/sniff.mjs <url> [--wait ms] [--click selector] [--all]'); process.exit(1); }
const waitMs = Number(opt('--wait', 8000));
const click = opt('--click', null);
const all = args.includes('--all');

// A system Chromium (CHROMIUM_PATH or /usr/bin/chromium) wins; otherwise
// Playwright's bundled Chromium, then the system Chrome.
const executablePath = process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const launchOpts = { headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
const browser = await chromium.launch(launchOpts).catch(() => chromium.launch({ ...launchOpts, channel: 'chrome' }));
const page = await (await browser.newContext({ userAgent: BROWSER_LIKE_USER_AGENT, viewport: { width: 1366, height: 900 } })).newPage();

page.on('response', async (res) => {
  const req = res.request();
  const type = res.headers()['content-type'] || '';
  if (!all && !['xhr', 'fetch'].includes(req.resourceType()) && !/json|xml/.test(type)) return;
  if (/\.(js|css|png|jpe?g|svg|woff2?|gif|ico)(\?|$)/.test(res.url())) return;
  let body = '';
  try { body = await res.text(); } catch { /* redirected or aborted */ }
  if (!all && !/^\s*[[{<]/.test(body)) return;
  console.log(JSON.stringify({
    method: req.method(), status: res.status(), url: res.url(), type: type.split(';')[0],
    post: req.postData()?.slice(0, 600) || undefined,
    bytes: body.length, head: body.slice(0, 400).replace(/\s+/g, ' '),
  }));
});

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  if (click) await page.click(click, { timeout: 10000 }).catch(e => console.error(`click failed: ${e.message}`));
  await page.waitForTimeout(waitMs);
  console.error(`final url: ${page.url()} | title: ${await page.title()}`);
} catch (err) {
  console.error(`navigation failed: ${err.message}`);
} finally {
  await browser.close();
}
