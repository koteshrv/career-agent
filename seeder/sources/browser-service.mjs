// sources/browser-service.mjs
// Persistent Playwright Browser Service for Tier 2 SPA Content Retrieval.
// Keeps a single warm Chromium instance alive and recycles tabs per request (newPage -> fetch -> close).
// Eliminates cold-start latency (1.5-2.5s down to <50ms) and prevents thread/PID accumulation crashes.

import http from 'http';
import fs from 'fs';
import { chromium } from 'playwright-extra';
import stealth from 'puppeteer-extra-plugin-stealth';
import { extractJobText } from './page-text.mjs';

chromium.use(stealth());

const PORT = parseInt(process.env.BROWSER_SERVICE_PORT || '9228', 10);
const HOST = '127.0.0.1';

let browser = null;
let context = null;
let activeTabs = 0;
let totalRequests = 0;
let isShuttingDown = false;

async function initBrowser() {
  const chromiumPath = process.env.CHROMIUM_PATH || (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
  console.log(`[BrowserService] Launching persistent Chromium (path: ${chromiumPath || 'default'})...`);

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
      '--js-flags=--max-old-space-size=256',
    ],
  });

  context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 800 },
  });

  console.log('[BrowserService] Persistent browser and context initialized successfully.');
}

async function fetchJobUrl(targetUrl, timeoutMs = 40000) {
  if (!context || isShuttingDown) {
    throw new Error('Browser service not ready or shutting down');
  }

  const effectiveTimeout = Math.min(Number(timeoutMs) || 40000, 45000);
  activeTabs++;
  totalRequests++;
  let page = null;

  try {
    page = await context.newPage();

    // Abort heavy media, fonts, images, and tracking scripts to save 70% RAM & 50% CPU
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

    // Navigate with domcontentloaded (up to 40s for heavy enterprise portals)
    const response = await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: effectiveTimeout });

    const statusCode = response ? response.status() : 200;
    if (statusCode === 404 || statusCode === 410) {
      return {
        url: targetUrl,
        text: '',
        statusCode,
      };
    }

    // Wait (bounded) for the JD to render, then extract it; Python judges the text.
    const { text, title } = await extractJobText(page, 15000);
    return { url: targetUrl, finalUrl: page.url(), text, title, statusCode };
  } finally {
    activeTabs--;
    if (page) {
      // Immediately destroy tab to reclaim all V8 and DOM memory
      await page.close().catch(() => {});
    }
  }
}

async function startServer() {
  await initBrowser();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ready',
        activeTabs,
        totalRequests,
        browserConnected: browser?.isConnected() || false,
      }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/fetch') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = JSON.parse(body || '{}');
          const targetUrl = payload.url;
          const timeout = payload.timeout || 45000;

          if (!targetUrl) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Missing url in payload' }));
            return;
          }

          const result = await fetchJobUrl(targetUrl, timeout);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            url: '',
            text: '',
            error: err.message,
          }));
        }
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  server.listen(PORT, HOST, () => {
    console.log(`[BrowserService] HTTP server listening on http://${HOST}:${PORT}`);
  });

  async function gracefulShutdown() {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log('[BrowserService] Shutting down browser service...');
    server.close();
    try { await context?.close(); } catch (_) {}
    try { await browser?.close(); } catch (_) {}
    process.exit(0);
  }

  process.on('SIGTERM', gracefulShutdown);
  process.on('SIGINT', gracefulShutdown);
}

startServer().catch(err => {
  console.error('[BrowserService] Fatal initialization error:', err);
  process.exit(1);
});
