// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Workstream provider — adapts Workstream (workstream.us) hourly careers portal.
// Board identifier is an 8-hex employer ID:
//   https://www.workstream.us/j/<board>/positions
// The listing HTML declares `var searchBaseUrl` and `var totalPages`.
// Each position card carries title, full store street address, employment type, and short description.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';

const BOARD_RE = /^[0-9a-f]{8}$/i;
const INTER_REQUEST_DELAY_MS = 600;
const MAX_PAGES = 50;

export function assertWorkstreamUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`workstream: forbidden url protocol/port: ${url}`);
  const host = u.hostname.toLowerCase();
  if (host !== 'www.workstream.us' && host !== 'workstream.us') {
    throw new Error(`workstream: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves 8-hex board ID from entry.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolveWorkstreamBoard(entry) {
  if (entry?.workstream?.board && BOARD_RE.test(String(entry.workstream.board))) {
    return String(entry.workstream.board).trim().toLowerCase();
  }
  if (typeof entry?.board === 'string' && BOARD_RE.test(entry.board.trim())) {
    return entry.board.trim().toLowerCase();
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      if (u.hostname.toLowerCase().endsWith('workstream.us')) {
        const m = /\/j\/([0-9a-f]{8})/i.exec(u.pathname);
        if (m) return m[1].toLowerCase();
      }
    } catch {}
  }
  return null;
}

function mapEmploymentType(type) {
  if (!type) return undefined;
  const s = String(type).toLowerCase();
  if (s.includes('full')) return 'full_time';
  if (s.includes('part')) return 'part_time';
  if (s.includes('contract')) return 'contract';
  if (s.includes('intern') || s.includes('seasonal')) return 'internship';
  return undefined;
}

/**
 * Parses Workstream listing HTML into preliminary Job rows.
 * @param {string} html
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseWorkstreamCards(html, company) {
  if (typeof html !== 'string' || !html) return [];
  const jobs = [];
  const seen = new Set();

  const parts = html.split(/<div\b[^>]*class=["'](?:[^"']*\s+)?position-card(?:\s+[^"']*)?["'][^>]*>/i);
  for (let i = 1; i < parts.length; i++) {
    const block = parts[i];
    const linkMatch = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!linkMatch) continue;

    let url = linkMatch[1].split('?')[0].trim();
    if (url.startsWith('/')) {
      url = `https://www.workstream.us${url}`;
    }
    if (seen.has(url)) continue;
    seen.add(url);

    const title = decodeEntities(linkMatch[2].replace(/<[^>]+>/g, '')).trim();
    if (!title) continue;

    const tagMatch = /<span\b[^>]*class=["'][^"']*tag[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block);
    const rawTag = tagMatch ? decodeEntities(tagMatch[1].replace(/<[^>]+>/g, '')).trim() : '';

    const addrMatch = /class=["'][^"']*position-address[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(block);
    const location = addrMatch ? decodeEntities(addrMatch[1].replace(/<[^>]+>/g, '')).trim() : '';

    const descMatch = /class=["'][^"']*position-short-desc[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(block);
    const shortDesc = descMatch ? decodeEntities(descMatch[1].replace(/<[^>]+>/g, '')).trim() : '';

    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url,
      company,
      location,
    };

    if (shortDesc) job.description = shortDesc;
    const empType = mapEmploymentType(rawTag);
    if (empType) job.employment_type = empType;

    jobs.push(job);
  }

  return jobs;
}

/** @type {Provider} */
export default {
  id: 'workstream',

  detect(entry) {
    const board = resolveWorkstreamBoard(entry);
    if (!board) return null;
    return { url: `https://www.workstream.us/j/${board}/positions` };
  },

  async fetch(entry, ctx) {
    const board = resolveWorkstreamBoard(entry);
    if (!board) {
      throw new Error(`workstream: cannot derive 8-hex board for ${entry.name} — provide board "<8-hex>" or careers_url matching /j/<8-hex>`);
    }

    const initUrl = assertWorkstreamUrl(`https://www.workstream.us/j/${board}/positions`);
    const initHtml = await fetchTextWithRetry(ctx, initUrl, {
      headers: { accept: 'text/html' },
      redirect: 'follow',
    });

    // Detect actual search base URL and total pages
    const baseMatch = /var searchBaseUrl = '([^']+)'/.exec(initHtml);
    const totalMatch = /var totalPages = (\d+)/.exec(initHtml);

    const baseUrl = baseMatch ? baseMatch[1] : `https://www.workstream.us/j/${board}/positions`;
    const totalPages = totalMatch ? parseInt(totalMatch[1], 10) : 1;

    const allJobs = [];
    const seenUrls = new Set();

    const page1Jobs = parseWorkstreamCards(initHtml, entry.name);
    for (const j of page1Jobs) {
      if (!seenUrls.has(j.url)) {
        seenUrls.add(j.url);
        allJobs.push(j);
      }
    }

    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : MAX_PAGES;
    const limit = Math.min(totalPages, ctxCap);

    for (let p = 2; p <= limit; p++) {
      await sleep(INTER_REQUEST_DELAY_MS, ctx);
      const pageUrl = assertWorkstreamUrl(`${baseUrl}?page=${p}`);
      const pageHtml = await fetchTextWithRetry(ctx, pageUrl, {
        headers: { accept: 'text/html' },
        redirect: 'follow',
      });
      const cards = parseWorkstreamCards(pageHtml, entry.name);
      if (cards.length === 0) break;
      for (const j of cards) {
        if (!seenUrls.has(j.url)) {
          seenUrls.add(j.url);
          allJobs.push(j);
        }
      }
    }

    return allJobs;
  },
};
