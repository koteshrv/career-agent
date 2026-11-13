// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Paycor provider — adapts Paycor Recruiting (formerly Newton / GNewton) career portals.
// Each employer portal is identified by a 32-hex clientId on `recruitingbypaycor.com`.
//
// Listing endpoint:
//   https://recruitingbypaycor.com/career/CareerHome.action?clientId=<clientId>
// Job detail endpoint:
//   https://recruitingbypaycor.com/career/JobIntroduction.action?clientId=<clientId>&id=<jobId>

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const BASE_URL = 'https://recruitingbypaycor.com/career';
const CLIENT_ID_RE = /^[a-f0-9]{32}$/i;
const INTER_REQUEST_DELAY_MS = 500;

export function assertPaycorUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`paycor: forbidden url protocol/port: ${url}`);
  if (u.hostname.toLowerCase() !== 'recruitingbypaycor.com') {
    throw new Error(`paycor: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves 32-hex clientId from entry.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolvePaycorClientId(entry) {
  if (entry?.paycor?.clientId && CLIENT_ID_RE.test(String(entry.paycor.clientId))) {
    return String(entry.paycor.clientId).toLowerCase();
  }
  if (typeof entry?.board === 'string' && CLIENT_ID_RE.test(entry.board.trim())) {
    return entry.board.trim().toLowerCase();
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      if (u.hostname.toLowerCase() === 'recruitingbypaycor.com') {
        const cid = u.searchParams.get('clientId');
        if (cid && CLIENT_ID_RE.test(cid.trim())) {
          return cid.trim().toLowerCase();
        }
      }
    } catch {}
  }
  return null;
}

/**
 * Parses listing HTML into preliminary Job rows.
 * @param {string} html
 * @param {string} company
 * @param {string} clientId
 * @returns {import('./_types.js').Job[]}
 */
export function parsePaycorListing(html, company, clientId) {
  if (typeof html !== 'string' || !html) return [];
  const jobs = [];
  const seen = new Set();

  // Pattern 1: structured gnewtonCareerGroupRowClass blocks
  const rowRe = /<div\b[^>]*class=["'][^"']*gnewtonCareerGroupRowClass[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*(?:<div\b[^>]*class=["'][^"']*gnewtonCareerGroupRowClass|<div\b[^>]*class=["'][^"']*gnewtonCareerGroupHeaderClass|<\/td>|$)/gi;
  let m;
  while ((m = rowRe.exec(html))) {
    const block = m[1];
    const linkMatch = /<a\b[^>]*href=["']([^"']*JobIntroduction\.action[^"']*)["'][^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!linkMatch) continue;

    const href = linkMatch[1];
    const rawTitle = linkMatch[2];
    const idMatch = /[?&]id=([a-f0-9]+)/i.exec(href);
    if (!idMatch) continue;

    const jobId = idMatch[1];
    if (seen.has(jobId)) continue;
    seen.add(jobId);

    const safeId = safeEncodeURIComponent(jobId);
    if (safeId === null) continue;

    const title = decodeEntities(rawTitle.replace(/<[^>]+>/g, '')).trim();
    if (!title) continue;

    const locMatch = /class=["'][^"']*gnewtonCareerGroupJobDescriptionClass[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(block);
    const location = locMatch ? decodeEntities(locMatch[1].replace(/<[^>]+>/g, '')).trim() : '';

    jobs.push({
      title,
      url: `${BASE_URL}/JobIntroduction.action?clientId=${clientId}&id=${safeId}`,
      company,
      location,
    });
  }

  // Fallback: any <a> linking JobIntroduction.action with id
  if (jobs.length === 0) {
    const anchorRe = /<a\b[^>]*href=["']([^"']*JobIntroduction\.action[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = anchorRe.exec(html))) {
      const href = am[1];
      const idMatch = /[?&]id=([a-f0-9]+)/i.exec(href);
      if (!idMatch) continue;
      const jobId = idMatch[1];
      if (seen.has(jobId)) continue;
      seen.add(jobId);

      const safeId = safeEncodeURIComponent(jobId);
      if (safeId === null) continue;

      const title = decodeEntities(am[2].replace(/<[^>]+>/g, '')).trim();
      if (!title || title.toLowerCase() === 'apply') continue;

      jobs.push({
        title,
        url: `${BASE_URL}/JobIntroduction.action?clientId=${clientId}&id=${safeId}`,
        company,
        location: '',
      });
    }
  }

  return jobs;
}

export function parsePaycorDetail(html) {
  if (typeof html !== 'string' || !html) return null;
  const posMatch = /id=["']gnewtonJobPosition["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const locMatch = /id=["']gnewtonJobLocationInfo["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const descMatch = /id=["']gnewtonJobDescriptionText["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);

  const cleanField = (raw) => {
    if (!raw) return '';
    // Strip leading <b>Label:</b>
    let s = raw.replace(/<b\b[^>]*>[\s\S]*?<\/b>/i, '');
    return decodeEntities(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  };

  const title = cleanField(posMatch ? posMatch[1] : '');
  const location = cleanField(locMatch ? locMatch[1] : '');
  const description = descMatch ? htmlToText(descMatch[1]) : '';

  return { title, location, description };
}

/** @type {Provider} */
export default {
  id: 'paycor',

  detect(entry) {
    const cid = resolvePaycorClientId(entry);
    if (!cid) return null;
    return { url: `${BASE_URL}/CareerHome.action?clientId=${cid}` };
  },

  async fetch(entry, ctx) {
    const cid = resolvePaycorClientId(entry);
    if (!cid) {
      throw new Error(`paycor: cannot derive 32-hex clientId for ${entry.name} — provide board "<32-hex>" or careers_url containing clientId=<32-hex>`);
    }
    const listUrl = assertPaycorUrl(`${BASE_URL}/CareerHome.action?clientId=${cid}`);
    const html = await fetchTextWithRetry(ctx, listUrl, {
      headers: { accept: 'text/html' },
      redirect: 'error',
    });

    const jobs = parsePaycorListing(html, entry.name, cid);

    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const fetchDetails = entry?.paycor?.fetchDetails === true && ctxCap === Infinity;
    const detailLimit = entry?.paycor?.detailLimit || 25;

    if (fetchDetails) {
      const targets = jobs.slice(0, detailLimit);
      for (const job of targets) {
        await sleep(INTER_REQUEST_DELAY_MS, ctx);
        try {
          const detailHtml = await fetchTextWithRetry(ctx, job.url, {
            headers: { accept: 'text/html' },
            redirect: 'error',
          });
          const detail = parsePaycorDetail(detailHtml);
          if (detail?.description) job.description = detail.description;
          if (detail?.location && !job.location) job.location = detail.location;
        } catch {}
      }
    }

    return jobs;
  },
};
