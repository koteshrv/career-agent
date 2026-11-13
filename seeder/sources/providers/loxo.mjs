// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Loxo provider — adapts Loxo recruiting agency career portals.
// Each board lives at `https://<host>/<slug>` where host is `app.loxo.co`, an agency subdomain
// (e.g. `fitnext.app.loxo.co`), or a regional pod (e.g. `pod4.app.loxo.co`).
// Listing links job details as `/job/<base64Token>`.
// Job detail page carries `og:title`, `og:description` (containing Location), and full HTML description
// inside `<script type="application/json">{"description":"..."}</script>`.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';

const LOXO_HOST_RE = /^(?:[a-z0-9-]+\.)?app\.loxo\.co$/i;
const INTER_REQUEST_DELAY_MS = 400;

export function assertLoxoUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`loxo: forbidden url protocol/port: ${url}`);
  if (!LOXO_HOST_RE.test(u.hostname.toLowerCase())) {
    throw new Error(`loxo: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves Loxo board "<host>/<slug>" from entry.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolveLoxoBoard(entry) {
  if (entry?.loxo?.board && typeof entry.loxo.board === 'string') {
    return entry.loxo.board.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  }
  if (typeof entry?.board === 'string') {
    const b = entry.board.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (b.includes('/')) {
      const host = b.split('/')[0].toLowerCase();
      if (LOXO_HOST_RE.test(host)) return b;
    }
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      if (LOXO_HOST_RE.test(u.hostname.toLowerCase())) {
        const seg = u.pathname.replace(/^\/+/, '').split('/')[0];
        if (seg && seg !== 'job' && seg !== 'login') {
          return `${u.hostname.toLowerCase()}/${seg}`;
        }
      }
    } catch {}
  }
  return null;
}

export function decodeLoxoExternalId(token) {
  if (!token) return '';
  try {
    const raw = Buffer.from(token, 'base64').toString('utf8');
    if (raw.includes('-') && /^[\x20-\x7E]+$/.test(raw)) {
      return raw;
    }
  } catch {}
  return token;
}

export function extractLoxoLocation(ogDesc) {
  if (!ogDesc || typeof ogDesc !== 'string') return '';
  const idx = ogDesc.indexOf('Location:');
  if (idx < 0) return '';
  let rest = ogDesc.slice(idx + 'Location:'.length);
  const sIdx = rest.indexOf('Salary:');
  if (sIdx >= 0) rest = rest.slice(0, sIdx);
  return rest.trim();
}

export function parseLoxoListing(html, baseHost, company) {
  if (typeof html !== 'string' || !html) return [];
  const jobs = [];
  const seen = new Set();

  const anchorRe = /<a\b[^>]*class=["'][^"']*job-title[^"']*["'][^>]*href=["'](\/job\/[A-Za-z0-9=_-]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(html))) {
    const path = m[1];
    const rawTitle = m[2];
    const url = `https://${baseHost}${path}`;
    if (seen.has(url)) continue;
    seen.add(url);

    const title = decodeEntities(rawTitle.replace(/<[^>]+>/g, '')).trim();
    if (!title) continue;

    jobs.push({
      title,
      url,
      company,
    });
  }

  // Fallback: any link to /job/<base64>
  if (jobs.length === 0) {
    const anyRe = /<a\b[^>]*href=["'](\/job\/([A-Za-z0-9=_-]+))["'][^>]*>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = anyRe.exec(html))) {
      const path = am[1];
      const url = `https://${baseHost}${path}`;
      if (seen.has(url)) continue;
      seen.add(url);

      const title = decodeEntities(am[3].replace(/<[^>]+>/g, '')).trim();
      if (!title) continue;

      jobs.push({
        title,
        url,
        company,
      });
    }
  }

  return jobs;
}

export function parseLoxoDetail(html) {
  if (typeof html !== 'string' || !html) return null;

  const ogTitleMatch = html.match(/property=["']og:title["']\s+content=["']([^"']*)["']/i) ||
                       html.match(/content=["']([^"']*)["']\s+property=["']og:title["']/i);
  let title = ogTitleMatch ? decodeEntities(ogTitleMatch[1]).trim() : '';
  if (title) {
    // Strip trailing " | <agency>"
    const pipeIdx = title.lastIndexOf(' | ');
    if (pipeIdx > 0) title = title.slice(0, pipeIdx).trim();
  }

  const ogDescMatch = html.match(/property=["']og:description["']\s+content=["']([^"']*)["']/i) ||
                      html.match(/content=["']([^"']*)["']\s+property=["']og:description["']/i);
  const location = ogDescMatch ? extractLoxoLocation(decodeEntities(ogDescMatch[1])) : '';

  let description = '';
  const scriptRe = /<script\b[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let sm;
  while ((sm = scriptRe.exec(html))) {
    try {
      const obj = JSON.parse(sm[1]);
      if (obj && typeof obj.description === 'string' && obj.description) {
        description = htmlToText(obj.description);
        break;
      }
    } catch {}
  }

  return { title, location, description };
}

/** @type {Provider} */
export default {
  id: 'loxo',

  detect(entry) {
    const board = resolveLoxoBoard(entry);
    if (!board) return null;
    return { url: `https://${board}` };
  },

  async fetch(entry, ctx) {
    const board = resolveLoxoBoard(entry);
    if (!board) {
      throw new Error(`loxo: cannot derive board for ${entry.name} — provide board "<host>/<slug>" or careers_url on app.loxo.co`);
    }

    const listingUrl = assertLoxoUrl(`https://${board}`);
    const host = new URL(listingUrl).hostname.toLowerCase();
    const html = await fetchTextWithRetry(ctx, listingUrl, {
      headers: { accept: 'text/html' },
      redirect: 'error',
    });

    const jobs = parseLoxoListing(html, host, entry.name);

    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const fetchDetails = entry?.loxo?.fetchDetails !== false && ctxCap === Infinity;
    const detailLimit = entry?.loxo?.detailLimit || 25;

    if (fetchDetails) {
      const targets = jobs.slice(0, detailLimit);
      for (const job of targets) {
        await sleep(INTER_REQUEST_DELAY_MS, ctx);
        try {
          const detailUrl = assertLoxoUrl(job.url);
          const detailHtml = await fetchTextWithRetry(ctx, detailUrl, {
            headers: { accept: 'text/html' },
            redirect: 'error',
          });
          const detail = parseLoxoDetail(detailHtml);
          if (detail) {
            if (detail.description) job.description = detail.description;
            if (detail.location) job.location = detail.location;
            if (detail.title) job.title = detail.title;
          }
        } catch {}
      }
    }

    return jobs;
  },
};
