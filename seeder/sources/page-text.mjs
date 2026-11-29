// Shared by fetch-playwright.mjs and browser-service.mjs: wait until a job page's
// real content has rendered (not a "Loading..." shell), then pull the JD text out
// of it. No Playwright import here, so neither caller registers plugins twice.
import { decodeEntities } from './providers/_html-entities.mjs';

// Runs in the page. Text of the largest JD container, else the largest
// main/article landmark, else the body ('' when nothing has rendered yet).
// With `strip`, site chrome (nav/header/footer) outside the JD is removed first;
// the chosen container's own lists and line breaks are kept.
function pickPageText(strip) {
  const JD = [
    '[data-automation-id="jobPostingDescription"]', '[itemprop="description"]',
    '[id*="job-detail" i]', '[class*="job-detail" i]', '[id*="jobdetail" i]', '[class*="jobdetail" i]',
    '[id*="job-description" i]', '[class*="job-description" i]',
    '[id*="jobdescription" i]', '[class*="jobdescription" i]', '.jd-desc', 'app-job-detail',
  ].join(',');
  const clean = (t) => (t || '').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n[\n ]*/g, '\n').trim();
  const largest = (sel) => {
    let best = '';
    for (const el of document.querySelectorAll(sel)) {
      if (el === document.body || el === document.documentElement) continue;
      const t = clean(el.innerText);
      if (t.length > best.length) best = t;
    }
    return best;
  };
  for (const sel of [JD, 'main, article, [role="main"]']) {
    const t = largest(sel);
    if (t.length >= 200) return t;
  }
  if (!document.body) return '';
  if (strip) {
    document.querySelectorAll('script, style, noscript, template, svg, nav, header, footer, [role=navigation], [role=banner], [role=contentinfo]')
      .forEach((el) => el.remove());
  }
  return clean(document.body.innerText);
}

// Runs in the page: the schema.org JobPosting description (raw markup) or null.
function pickJsonLd() {
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const data = JSON.parse(s.textContent.trim());
      const items = Array.isArray(data) ? data : [data];
      for (const i of [...items]) if (i && Array.isArray(i['@graph'])) items.push(...i['@graph']);
      for (const item of items) {
        const type = item && item['@type'];
        if ((type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting')))
          && typeof item.description === 'string' && item.description.trim().length > 50) {
          return item.description;
        }
      }
    } catch {}
  }
  return null;
}

// Request filter for the browser tiers (fetch-playwright.mjs, browser-service.mjs).
// Judged by Playwright resourceType, NOT by file extension: a stylesheet or an
// SPA chunk served from an extensionless URL (/_next/static/chunks/..., ?v=hash)
// and every XHR slipped through the old extension regex, so one render fired
// 10-40 same-host requests while the domain limiter had paced exactly one.
// script / xhr / fetch must still pass - an SPA renders the JD from them.
const ABORT_TYPES = new Set(['stylesheet', 'image', 'font', 'media', 'other']);
const TRACKERS = [
  'google-analytics', 'googletagmanager', 'doubleclick', 'hotjar',
  'dynatrace', 'newrelic', 'adobedtm', 'demdex', 'bat.bing.com',
];

/** @param {string} resourceType @param {string} url @returns {boolean} */
export function shouldAbortRequest(resourceType, url) {
  if (resourceType === 'document') return false;
  if (ABORT_TYPES.has(resourceType)) return true;
  const u = (url || '').toLowerCase();
  return TRACKERS.some(t => u.includes(t));
}

/** Markup (possibly entity-escaped, e.g. `&lt;p&gt;`) -> plain text, uncapped. Exported for tests. */
export function markupToText(html) {
  let s = typeof html === 'string' ? html : '';
  for (let i = 0; i < 2; i++) { // 1st pass reveals escaped tags, 2nd strips them and decodes text entities
    s = decodeEntities(s
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<br\s*\/?>|<\/(?:p|li|div|h[1-6]|tr|ul|ol|section)\s*>/gi, '\n')
      .replace(/<(?:[^>"']|"[^"]*"|'[^']*')+>/g, ' '));
  }
  return s.replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n[\n ]*/g, '\n').trim();
}

/**
 * Waits (bounded by waitMs) for the JD to render: a JSON-LD JobPosting, or page
 * text that is not a loading shell and has stopped growing. Then extracts.
 * Polls from Node with page.evaluate (not waitForFunction, which evals a string
 * in the page and fails under a CSP without 'unsafe-eval').
 * @returns {Promise<{text: string, title: string}>}
 */
export async function extractJobText(page, waitMs = 15000) {
  const deadline = Date.now() + waitMs;
  let lastLen = -1;
  let stable = 0;
  while (Date.now() < deadline) {
    if (await page.evaluate(pickJsonLd).catch(() => null)) break;
    const t = await page.evaluate(pickPageText, false).catch(() => '');
    if (t.length !== lastLen) { lastLen = t.length; stable = 0; } else stable++;
    const shell = t.length < 600 && /loading|please wait/i.test(t);
    // ~1s stable with real content, or ~3s stable with whatever there is.
    if (!shell && ((t.length >= 300 && stable >= 2) || (t.length > 0 && stable >= 6))) break;
    await page.waitForTimeout(500);
  }

  const title = await page.title().catch(() => '');
  const ld = await page.evaluate(pickJsonLd).catch(() => null);
  const ldText = ld ? markupToText(ld) : '';
  if (ldText.length >= 500) return { text: ldText, title };
  const text = await page.evaluate(pickPageText, true).catch(() => '');
  return { text: ldText.length >= text.length ? ldText : text, title };
}
