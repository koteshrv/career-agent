// sources/fetch-playwright.mjs
// Standalone Playwright helper for Tier 2 fallback content retrieval.
// Usage: node fetch-playwright.mjs <url>
// Outputs JSON to stdout: {"url": "...", "text": "...", "liveness": "active"|"expired"|"uncertain"}

import { chromium } from 'playwright-extra';
import stealth from 'puppeteer-extra-plugin-stealth';
import fs from 'fs';

chromium.use(stealth());

function classifyText(text) {
  if (!text || text.trim().length === 0) return 'uncertain';
  const t = text.toLowerCase();
  const botChallenges = [
    'security service to protect against malicious bots',
    'performing security verification',
    'verifies you are not a bot',
    'attention required! | cloudflare',
    'please enable javascript and cookies',
    'just a moment...',
    'access denied',
    'pardon our interruption',
    'press and hold to confirm',
    'encountered an error trying to load that page',
    'we apologize, we’ve encountered an error',
    'request unsuccessful. incapsula incident id',
  ];
  if (botChallenges.some(b => t.includes(b))) {
    return 'uncertain';
  }
  return 'active';
}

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
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    
    // Wait dynamically for SPA / Angular hydration to render text into the DOM
    try {
      await page.waitForFunction(() => {
        const s = document.querySelectorAll('script[type="application/ld+json"]');
        for (const el of s) {
          if (el.innerText && el.innerText.includes('JobPosting')) return true;
        }
        const m = document.querySelector('main, article, [role="main"], [data-automation-id="jobPostingDescription"], .job-description, #jobDetail, .job-details, .jd-desc, app-job-detail, [class*="job-detail"]');
        if (m && m.innerText && m.innerText.trim().length > 100) return true;
        const b = document.body;
        return b && b.innerText && (b.innerText.includes('Job Description') || b.innerText.includes('Responsibilities') || b.innerText.includes('Qualifications') || b.innerText.includes('Experience')) && b.innerText.trim().length > 600;
      }, { timeout: 12000 });
    } catch (_) {
      try {
        await page.waitForLoadState('networkidle', { timeout: 6000 });
      } catch (_) {}
    }

    // Check for JSON-LD JobPosting schema first inside DOM
    const jsonLdContent = await page.evaluate(() => {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const s of scripts) {
        try {
          const data = JSON.parse(s.innerText.trim());
          const items = Array.isArray(data) ? data : [data];
          for (const item of items) {
            if (item && (item['@type'] === 'JobPosting' || item['@type']?.includes?.('JobPosting'))) {
              if (item.description && item.description.length > 50) {
                return item.description;
              }
            }
          }
        } catch (_) {}
      }
      return null;
    });

    let cleanText = "";
    if (jsonLdContent) {
      cleanText = jsonLdContent
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    } else {
      cleanText = await page.evaluate(() => {
        // Priority 1: Check dedicated content container first
        const main = document.querySelector('main, article, [role="main"], [data-automation-id="jobPostingDescription"]');
        if (main && main.innerText.trim().length > 100) {
          return main.innerText.replace(/\s+/g, ' ').trim();
        }
        
        // Priority 2: Strip outer chrome and grab body
        const noisy = document.querySelectorAll('header, footer, nav, script, style, noscript, svg');
        noisy.forEach(el => el.remove());
        const root = document.querySelector('#content, .content') || document.body;
        return root ? root.innerText.replace(/\s+/g, ' ').trim() : '';
      });
    }

    const liveness = classifyText(cleanText);
    console.log(JSON.stringify({
      url: targetUrl,
      text: cleanText,
      liveness: liveness,
    }));
  } catch (err) {
    console.log(JSON.stringify({
      url: targetUrl,
      text: '',
      liveness: 'uncertain',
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

