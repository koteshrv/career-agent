// sources/fetch-playwright.mjs
// Standalone Playwright helper for Tier 2 fallback content retrieval.
// Usage: node fetch-playwright.mjs <url>
// Outputs JSON to stdout: {"url", "text", "title", "statusCode"} or {"url", "text": "", "error"}

import { chromium } from 'playwright-extra';
import stealth from 'puppeteer-extra-plugin-stealth';
import fs from 'fs';
import { extractJobText } from './page-text.mjs';

chromium.use(stealth());

async function main() {
  const targetUrl = process.argv[2];
  if (!targetUrl) {
    console.error(JSON.stringify({ error: "Missing URL argument" }));
    process.exit(1);
  }

  let browser;
  let context;
  try {
    const chromiumPath = process.env.CHROMIUM_PATH || (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
    browser = await chromium.launch({
      headless: true,
      executablePath: chromiumPath,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-seccomp-filter-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-crash-reporter',
        '--no-zygote',
        '--blink-settings=imagesEnabled=false',
        '--js-flags=--max-old-space-size=128',
      ],
    });

    context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 800 },
    });

    const page = await context.newPage();

    // Abort heavy media, fonts, and images to save bandwidth and 70% RAM
    await page.route('**/*.{png,jpg,jpeg,gif,webp,svg,ico,woff,woff2,ttf,otf,eot,mp4,webm,mp3}', route => route.abort());
    // Abort heavy media, fonts, images, and analytics/tracking beacons to cut page load time by 50%
    await page.route('**/*', route => {
      if (route.request().resourceType() === 'document') {
        return route.continue();
      }
      const url = route.request().url().toLowerCase();
      if (
        url.match(/\.(png|jpg|jpeg|gif|webp|svg|ico|woff|woff2|ttf|otf|eot|mp4|webm|mp3)$/i) ||
        url.includes('google-analytics') ||
        url.includes('googletagmanager') ||
        url.includes('doubleclick') ||
        url.includes('hotjar') ||
        url.includes('dynatrace') ||
        url.includes('newrelic') ||
        url.includes('adobedtm') ||
        url.includes('demdex') ||
        url.includes('bat.bing.com')
      ) {
        return route.abort();
      }
      return route.continue();
    });
    
    // Navigate with domcontentloaded and generous 45s timeout for enterprise SPAs under VPN
    const response = await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const statusCode = response ? response.status() : 200;
    const { text, title } = statusCode === 404 || statusCode === 410
      ? { text: '', title: '' }
      : await extractJobText(page, 15000);
    // Python (fetcher/jd_fetcher.py) judges the text: bot wall, closed, junk or a real JD.
    console.log(JSON.stringify({ url: targetUrl, finalUrl: page.url(), text, title, statusCode }));
  } catch (err) {
    console.log(JSON.stringify({
      url: targetUrl,
      text: '',
      error: err.message,
    }));
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}

main();

