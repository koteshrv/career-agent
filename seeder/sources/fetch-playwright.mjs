// sources/fetch-playwright.mjs
// Standalone Playwright helper for Tier 2 fallback content retrieval.
// Usage: node fetch-playwright.mjs <url>
// Outputs JSON to stdout: {"url": "...", "text": "...", "liveness": "active"|"expired"|"uncertain"}

import { chromium } from 'playwright';
import fs from 'fs';

function classifyText(text) {
  if (!text || text.length < 150) return 'expired';
  const t = text.toLowerCase();
  if (t.includes('404 not found') || t.includes('410 gone') || t.includes('page not found') || t.includes('position is closed')) {
    return 'expired';
  }
  const expiredPhrases = [
    'no longer available',
    'no longer accepting applications',
    'job has been filled',
    'job is closed',
    'we are no longer hiring for this role',
  ];
  if (expiredPhrases.some(p => t.includes(p))) return 'expired';
  return 'active';
}

async function main() {
  const targetUrl = process.argv[2];
  if (!targetUrl) {
    console.error(JSON.stringify({ error: "Missing URL argument" }));
    process.exit(1);
  }

  let browser;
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
        '--single-process',
      ],
    });

    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 800 },
    });

    const page = await context.newPage();
    
    // Navigate with networkidle or domcontentloaded with generous timeout
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
    
    // Wait briefly for hydration
    // Wait dynamically for SPA / Angular hydration to render text into the DOM
    try {
      await page.waitForLoadState('networkidle', { timeout: 4000 });
    } catch (_) {}
      await page.waitForFunction(() => {
        const m = document.querySelector('main, article, [role="main"], [data-automation-id="jobPostingDescription"]');
        return m && m.innerText.trim().length > 100;
      }, { timeout: 8000 });
    } catch (_) {
      try {
        await page.waitForLoadState('networkidle', { timeout: 4000 });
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
      // Clean unnecessary DOM trees before grabbing visible text
      cleanText = await page.evaluate(() => {
        // Priority 1: Check dedicated content container first
        const main = document.querySelector('main, article, [role="main"], [data-automation-id="jobPostingDescription"]');
        if (main && main.innerText.trim().length > 100) {
          return main.innerText.replace(/\s+/g, ' ').trim();
        }
        
        // Priority 2: Strip outer chrome and grab body
        const noisy = document.querySelectorAll('header, footer, nav, script, style, noscript, svg');
        noisy.forEach(el => el.remove());
        
        // Priority to main containers if present
        const main = document.querySelector('main, article, [role="main"], [data-automation-id="jobPostingDescription"], #content, .content');
        const root = main || document.body;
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
    if (browser) {
      await browser.close();
    }
  }
}

main();

