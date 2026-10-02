// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Ramco Systems provider — ramco.com/careers/jobs-by-locations embeds every
// opening in one inline script, `const jobData = [ {...}, ... ]`. It is a JS
// literal, not JSON (some strings use backticks, with raw newlines), so a
// small tokenizer reads it — no eval, no `new Function`. Single company on a
// fixed host: reachable only by an explicit `provider: ramco`; no entry keys.
//
// Postings link to `/careers/jobs-by-locations/<page_path>`. The description
// (roles, experience, skills) comes with the list. Contact fields in the rows
// (hr_spoc, hiring_manager) are never read.

import { fetchTextWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const ORIGIN = 'https://www.ramco.com';
const LIST_PATH = '/careers/jobs-by-locations';
const MARKER = /\bconst\s+jobData\s*=\s*\[/;
const ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };

/**
 * Read the `jobData` array out of the page HTML: an array of flat objects
 * whose values are "..." / `...` strings or bare literals. Exported for tests.
 * @param {string} html
 * @returns {Record<string, any>[]}
 */
export function parseJobData(html) {
  const m = MARKER.exec(html);
  if (!m) throw new Error('ramco: `const jobData = [` not found in the careers page');
  let i = m.index + m[0].length;
  const fail = (what) => { throw new Error(`ramco: jobData is not the expected shape (${what} at offset ${i - m.index})`); };
  const skip = () => { while (i < html.length && /[\s,]/.test(html[i])) i++; };

  const readString = () => {
    const quote = html[i++];
    let out = '';
    for (; i < html.length; i++) {
      const c = html[i];
      if (c === quote) { i++; return out; }
      if (quote === '`' && c === '$' && html[i + 1] === '{') fail('template substitution');
      if (c !== '\\') { out += c; continue; }
      const n = html[++i];
      if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(html.slice(i + 1, i + 5))) { out += String.fromCharCode(parseInt(html.slice(i + 1, i + 5), 16)); i += 4; }
      else out += ESCAPES[n] ?? n ?? '';
    }
    return fail('unterminated string');
  };

  const rows = [];
  for (;;) {
    skip();
    if (html[i] === ']') return rows;
    if (html[i] !== '{') fail('expected { or ]');
    i++;
    /** @type {Record<string, any>} */
    const row = {};
    for (;;) {
      skip();
      if (html[i] === '}') { i++; break; }
      if (html[i] !== '"' && html[i] !== '`') fail('expected a quoted key');
      const key = readString();
      skip();
      if (html[i++] !== ':') fail('expected :');
      skip();
      if (html[i] === '"' || html[i] === '`') row[key] = readString();
      else {
        const lit = /^[^,}\s]+/.exec(html.slice(i, i + 40));
        if (!lit) fail('empty value');
        row[key] = lit[0] === 'null' ? null : lit[0];
        i += lit[0].length;
      }
    }
    rows.push(row);
  }
}

/**
 * Normalize the page into jobs. Exported for tests.
 * @param {string} html
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseRamcoPage(html, company) {
  const jobs = [];
  for (const row of parseJobData(String(html ?? ''))) {
    const title = typeof row.job_title === 'string' ? row.job_title.replace(/\s+/g, ' ').trim() : '';
    if (!title || !row.page_path || (row.job_status && row.job_status !== 'Active')) continue;
    const slug = safeEncodeURIComponent(row.page_path);
    if (slug === null) continue;
    const job = { title, url: `${ORIGIN}${LIST_PATH}/${slug}`, company, location: typeof row.location === 'string' ? row.location.trim() : '' };
    const description = [row.roles_responsibilities, row.experience, row.skills]
      .filter((p) => typeof p === 'string' && p.trim())
      .map((p) => htmlToText(p))
      .filter(Boolean)
      .join('\n');
    if (description) job.description = description;
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'ramco',

  detect(entry) {
    return entry?.provider === 'ramco' ? { url: ORIGIN + LIST_PATH } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Ramco Systems';
    const html = await fetchTextWithRetry(ctx, ORIGIN + LIST_PATH, { redirect: 'error', timeoutMs: 30_000 });
    const seen = new Set();
    return parseRamcoPage(html, company).filter((j) => !seen.has(j.url) && seen.add(j.url));
  },
};
