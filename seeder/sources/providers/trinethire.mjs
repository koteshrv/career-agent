// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// TriNet Hire provider — scrapes the public job table hosted at
// `https://app.trinethire.com/companies/<id>-<slug>/jobs`.
// The company board is addressed by the numeric ID in the path.

import { fetchTextWithRetry, BROWSER_LIKE_USER_AGENT } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const HOST = 'app.trinethire.com';
const ORIGIN = `https://${HOST}`;
const BOARD_PATH_RE = /^\/companies\/(\d+(?:-[a-z0-9-]+)?)(?:\/jobs)?(?:\/|$)/i;

/**
 * Extracts the board path segment from an entry, or null if not TriNet Hire.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolveBoard(entry) {
  const explicit = entry?.trinethire?.board || entry?.board;
  if (typeof explicit === 'string' && /^\d+(?:-[a-z0-9-]+)?$/.test(explicit.trim())) {
    return explicit.trim();
  }
  const raw = entry?.careers_url || entry?.url || entry?.api;
  if (!raw || typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== HOST) return null;
    const m = BOARD_PATH_RE.exec(u.pathname);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/**
 * Maps TriNet Hire's job type picklist to standard values.
 * @param {string} [type]
 * @returns {string | undefined}
 */
export function mapEmploymentType(type) {
  if (!type || typeof type !== 'string') return undefined;
  switch (type.trim().toLowerCase()) {
    case 'full-time':
      return 'full_time';
    case 'part-time':
      return 'part_time';
    case 'contractor':
    case 'temporary':
      return 'contract';
    case 'intern':
      return 'internship';
    default:
      return undefined;
  }
}

/**
 * Parse one TriNet Hire listing page. Exported for tests.
 * @param {string} html
 * @param {string} defaultCompany
 * @returns {import('./_types.js').Job[]}
 */
export function parseTrinetHireJobs(html, defaultCompany = '') {
  if (!html || typeof html !== 'string') return [];
  const jobs = [];
  const seen = new Set();

  // Company title fallback from <title>Careers at (.*?)</title>
  const titleMatch = html.match(/<title>\s*(?:Careers\s+at\s+)?(.*?)\s*<\/title>/i);
  const company = (titleMatch && titleMatch[1] && !/^404/i.test(titleMatch[1]))
    ? decodeEntities(titleMatch[1].trim())
    : defaultCompany;

  const rows = html.split(/<tr\b[^>]*class=["'][^"']*\bjob\b[^"']*["']/i).slice(1);
  for (const row of rows) {
    const endIdx = row.indexOf('</tr>');
    const chunk = endIdx !== -1 ? row.slice(0, endIdx) : row;

    const linkMatch = chunk.match(/<a\b[^>]*href=["'](\/companies\/[^"'/]+\/jobs\/(\d+)(?:-[^"']*)?)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;

    const href = linkMatch[1];
    const rawId = linkMatch[2];
    const rawTitle = linkMatch[3].replace(/<[^>]+>/g, '').trim();
    if (!rawTitle || !rawId) continue;

    const id = safeEncodeURIComponent(rawId);
    if (id === null) continue;
    if (seen.has(id)) continue;
    seen.add(id);

    const typeMatch = chunk.match(/<td\b[^>]*class=["'][^"']*\btype\b[^"']*["'][^>]*>([\s\S]*?)<\/td>/i);
    const rawType = typeMatch ? typeMatch[1].replace(/<[^>]+>/g, '').trim() : '';

    const locMatch = chunk.match(/<td\b[^>]*class=["'][^"']*\blocation\b[^"']*["'][^>]*>([\s\S]*?)<\/td>/i);
    const rawLoc = locMatch ? locMatch[1].replace(/<[^>]+>/g, '').trim() : '';

    const title = decodeEntities(rawTitle.replace(/\s+/g, ' '));
    const location = decodeEntities(rawLoc.replace(/\s+/g, ' '));
    const empType = mapEmploymentType(rawType);

    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url: `${ORIGIN}${href}`,
      company,
      location,
    };

    if (empType) {
      job.employmentType = empType;
    }

    if (/remote/i.test(location) || /remote/i.test(title)) {
      job.workMode = 'remote';
    }

    jobs.push(job);
  }

  return jobs;
}

/** @type {Provider} */
export default {
  id: 'trinethire',

  detect(entry) {
    const board = resolveBoard(entry);
    return board ? { url: `${ORIGIN}/companies/${board}/jobs` } : null;
  },

  async fetch(entry, ctx) {
    const board = resolveBoard(entry);
    if (!board) {
      throw new Error(`trinethire: cannot derive company board for ${entry?.name || entry?.company} — careers_url must be https://app.trinethire.com/companies/<id>/jobs`);
    }

    const company = entry?.company || entry?.name || '';
    const url = `${ORIGIN}/companies/${board}/jobs`;

    const html = await fetchTextWithRetry(ctx, url, {
      headers: {
        accept: 'text/html',
        'user-agent': BROWSER_LIKE_USER_AGENT,
      },
      redirect: 'error',
      timeoutMs: 20_000,
    });

    return parseTrinetHireJobs(html, company);
  },
};
