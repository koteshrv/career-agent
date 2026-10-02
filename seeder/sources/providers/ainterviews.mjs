// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// AInterviews provider — the public JSON API behind an ainterviews.com job
// board (https://ainterviews.com/job_board/<board>/). Multi-tenant by board
// slug; one unpaginated response carries the whole board, descriptions inline.
//
// Entry keys (tracked_companies): `careers_url` of the form
// https://ainterviews.com/job_board/<board>/ (auto-detected), or an explicit
// `provider: ainterviews` with `ainterviews: { board: "<board>" }` when the
// company's own careers domain merely redirects there.

import { fetchJsonWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { htmlToText } from './_html-to-text.mjs';

const ORIGIN = 'https://ainterviews.com';
const BOARD_RE = /^[A-Za-z0-9_-]{1,100}$/;

/** Board slug from `ainterviews.board` or the careers_url path; null when neither yields one. */
function resolveBoard(entry) {
  const explicit = entry?.ainterviews?.board;
  if (typeof explicit === 'string' && BOARD_RE.test(explicit)) return explicit;
  if (typeof entry?.careers_url !== 'string') return null;
  let url;
  try {
    url = new URL(entry.careers_url);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !/^(www\.)?ainterviews\.com$/.test(url.hostname)) return null;
  const board = url.pathname.match(/^\/job_board\/([^/]+)/)?.[1];
  return board && BOARD_RE.test(board) ? board : null;
}

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Normalize the board response. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} board
 * @returns {import('./_types.js').Job[]}
 */
export function parseAinterviewsResponse(json, company, board) {
  if (json == null) return [];
  const rows = json.jobs;
  if (rows == null && (Object.keys(json).length === 0 || 'jobs' in json)) return [];
  if (!Array.isArray(rows)) {
    throw new Error(`ainterviews: expected jobs[], got keys [${Object.keys(json).join(', ')}]`);
  }
  const jobs = [];
  for (const row of rows) {
    const title = typeof row?.title === 'string' ? row.title.trim() : '';
    if (!title || row.id == null || row.id === '') continue;
    const seg = safeEncodeURIComponent(row.id);
    if (seg === null) continue;
    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url: `${ORIGIN}/job_board/${board}/job/${seg}/`,
      company,
      location: typeof row.location === 'string' ? row.location.trim() : '',
      postedAt: toEpochMs(row.posted_date),
    };
    const description = htmlToText(row.description);
    if (description) job.description = description;
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'ainterviews',

  detect(entry) {
    // Claim an ainterviews.com careers_url; a bare `ainterviews.board` on a
    // branded domain needs the explicit provider.
    const board = entry?.provider === 'ainterviews'
      ? resolveBoard(entry)
      : resolveBoard({ careers_url: entry?.careers_url });
    return board ? { url: `${ORIGIN}/api/job_board/${board}/jobs/` } : null;
  },

  async fetch(entry, ctx) {
    const board = resolveBoard(entry);
    if (!board) {
      throw new Error('ainterviews: set careers_url to https://ainterviews.com/job_board/<board>/ or ainterviews.board');
    }
    const json = await fetchJsonWithRetry(ctx, `${ORIGIN}/api/job_board/${board}/jobs/`, {
      headers: { accept: 'application/json' },
      redirect: 'error',
    });
    return parseAinterviewsResponse(json, entry.name || board, board);
  },
};
