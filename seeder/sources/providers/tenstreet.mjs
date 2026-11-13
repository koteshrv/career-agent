// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Tenstreet provider — adapts Tenstreet Pulse carrier profiles.
// Listing URL:
//   https://pulse.tenstreet.com/share_app_index.php?company_id=<companyId>
// Detail URL:
//   https://pulse.tenstreet.com/share_app_show_active_jobs.php?active_job_id=<jobId>&company_id=<companyId>&portal_user_id=1
// Detail page carries job title, HTML description, and JSON location array (active_job_array).

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';

const COMPANY_ID_RE = /^[0-9]+$/;
const INTER_REQUEST_DELAY_MS = 500;

export function assertTenstreetUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`tenstreet: forbidden url protocol/port: ${url}`);
  if (u.hostname.toLowerCase() !== 'pulse.tenstreet.com') {
    throw new Error(`tenstreet: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves numeric companyId from entry.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolveTenstreetCompanyId(entry) {
  if (entry?.tenstreet?.companyId && COMPANY_ID_RE.test(String(entry.tenstreet.companyId).trim())) {
    return String(entry.tenstreet.companyId).trim();
  }
  if (typeof entry?.board === 'string' && COMPANY_ID_RE.test(entry.board.trim())) {
    return entry.board.trim();
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      if (u.hostname.toLowerCase().endsWith('tenstreet.com')) {
        const cid = u.searchParams.get('company_id');
        if (cid && COMPANY_ID_RE.test(cid.trim())) return cid.trim();
      }
    } catch {}
  }
  return null;
}

export function parseTenstreetListing(html, companyId, defaultCompany) {
  if (typeof html !== 'string' || !html) return { company: defaultCompany, jobIds: [] };

  const compMatch = html.match(/id=["']carrier_detail_company_name["'][^>]*>([\s\S]*?)<\/span>/i);
  let company = defaultCompany;
  if (compMatch) {
    const parsed = decodeEntities(compMatch[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (parsed) company = parsed;
  }

  const jobIds = [];
  const seen = new Set();
  const re = /active_job_id=([0-9]+)/gi;
  let m;
  while ((m = re.exec(html))) {
    const id = m[1];
    if (!seen.has(id)) {
      seen.add(id);
      jobIds.push(id);
    }
  }

  return { company, jobIds };
}

export function parseTenstreetDetail(html) {
  if (typeof html !== 'string' || !html) return null;

  const titleMatch = html.match(/id=["']job_title["'][^>]*>([\s\S]*?)<\//i) ||
                     html.match(/class=["']job_title["'][^>]*>([\s\S]*?)<\//i);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/<[^>]+>/g, '')).trim() : '';

  const descMatch = html.match(/id=["']job_description["'][^>]*>([\s\S]*?)<\/div>/i);
  const description = descMatch ? htmlToText(descMatch[1]) : '';

  let location = '';
  const arrMatch = html.match(/var active_job_array = (\[[\s\S]*?\]);/);
  if (arrMatch) {
    try {
      const arr = JSON.parse(arrMatch[1]);
      if (Array.isArray(arr)) {
        const states = new Set();
        for (const item of arr) {
          const st = item.state || (item.location_type === 'select_states' ? item.value : null);
          if (st && typeof st === 'string' && st.length <= 4) {
            states.add(st.toUpperCase().trim());
          }
        }
        if (states.size > 0) {
          location = Array.from(states).join(', ') + ', US';
        }
      }
    } catch {}
  }

  return { title, description, location };
}

/** @type {Provider} */
export default {
  id: 'tenstreet',

  detect(entry) {
    const cid = resolveTenstreetCompanyId(entry);
    if (!cid) return null;
    return { url: `https://pulse.tenstreet.com/share_app_index.php?company_id=${cid}` };
  },

  async fetch(entry, ctx) {
    const cid = resolveTenstreetCompanyId(entry);
    if (!cid) {
      throw new Error(`tenstreet: cannot derive numeric companyId for ${entry.name} — provide board "<companyId>" or careers_url containing company_id=<digits>`);
    }

    const listingUrl = assertTenstreetUrl(`https://pulse.tenstreet.com/share_app_index.php?company_id=${cid}`);
    const listingHtml = await fetchTextWithRetry(ctx, listingUrl, {
      headers: { accept: 'text/html' },
      redirect: 'error',
    });

    const { company, jobIds } = parseTenstreetListing(listingHtml, cid, entry.name);
    if (jobIds.length === 0) return [];

    const jobs = [];
    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const fetchDetails = entry?.tenstreet?.fetchDetails !== false && ctxCap === Infinity;
    const detailLimit = entry?.tenstreet?.detailLimit || 25;

    const targets = fetchDetails ? jobIds.slice(0, detailLimit) : jobIds;

    for (let i = 0; i < targets.length; i++) {
      const id = targets[i];
      const detailUrl = assertTenstreetUrl(
        `https://pulse.tenstreet.com/share_app_show_active_jobs.php?active_job_id=${id}&company_id=${cid}&portal_user_id=1`
      );

      /** @type {import('./_types.js').Job} */
      const job = {
        title: `Job ${id}`,
        url: detailUrl,
        company,
      };

      if (fetchDetails) {
        if (i > 0) await sleep(INTER_REQUEST_DELAY_MS, ctx);
        try {
          const detailHtml = await fetchTextWithRetry(ctx, detailUrl, {
            headers: { accept: 'text/html' },
            redirect: 'error',
          });
          const detail = parseTenstreetDetail(detailHtml);
          if (detail) {
            if (detail.title) job.title = detail.title;
            if (detail.description) job.description = detail.description;
            if (detail.location) job.location = detail.location;
          }
        } catch {}
      }

      jobs.push(job);
    }

    return jobs;
  },
};
