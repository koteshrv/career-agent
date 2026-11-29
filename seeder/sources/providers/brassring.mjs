// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// BrassRing provider — adapts IBM Kenexa BrassRing "Talent Gateway" career portals.
// Board format:
//   <host>?partnerid=<n>&siteid=<n>
// (e.g. `sjobs.brassring.com?partnerid=25416&siteid=6007`)
// Home page:
//   https://<host>/TGnewUI/Search/Home/Home?partnerid=<partner>&siteid=<site>
// Listing endpoint:
//   POST https://<host>/TgNewUI/Search/Ajax/ProcessSortAndShowMoreJobs

import { fetchTextWithRetry, fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';

const HOST_RE = /^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)*\.brassring\.com$/i;
const ID_RE = /^[0-9]+$/;
const INTER_REQUEST_DELAY_MS = 400;
const MAX_PAGES = 50;

export function assertBrassringUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`brassring: forbidden url protocol/port: ${url}`);
  if (!u.hostname.toLowerCase().endsWith('.brassring.com')) {
    throw new Error(`brassring: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves { host, partner, site } from entry.
 * @param {any} entry
 * @returns {{ host: string, partner: string, site: string } | null}
 */
export function resolveBrassringBoard(entry) {
  let raw = '';
  if (entry?.brassring?.board && typeof entry.brassring.board === 'string') {
    raw = entry.brassring.board.trim();
  } else if (typeof entry?.board === 'string') {
    raw = entry.board.trim();
  } else {
    const urlStr = entry?.careers_url || entry?.url || entry?.api;
    if (typeof urlStr === 'string') {
      try {
        const u = new URL(urlStr);
        if (u.hostname.toLowerCase().endsWith('.brassring.com')) {
          const p = u.searchParams.get('partnerid') || u.searchParams.get('PartnerId');
          const s = u.searchParams.get('siteid') || u.searchParams.get('SiteId');
          if (p && s) return { host: u.hostname.toLowerCase(), partner: p.trim(), site: s.trim() };
        }
      } catch {}
    }
  }

  if (raw) {
    raw = raw.replace(/^https?:\/\//i, '');
    const [hostPart, queryPart] = raw.split('?');
    if (hostPart && queryPart && HOST_RE.test(hostPart)) {
      try {
        const params = new URLSearchParams(queryPart);
        const p = params.get('partnerid') || params.get('PartnerId');
        const s = params.get('siteid') || params.get('SiteId');
        if (p && s && ID_RE.test(p) && ID_RE.test(s)) {
          return { host: hostPart.toLowerCase(), partner: p, site: s };
        }
      } catch {}
    }
  }

  return null;
}

export function extractTokens(html) {
  if (typeof html !== 'string') return null;

  const tokenMatch = /name=["']__RequestVerificationToken["'][^>]*value=["']([^"']*)["']/i.exec(html) ||
                     /value=["']([^"']*)["'][^>]*name=["']__RequestVerificationToken["']/i.exec(html);
  const valueMatch = /id=["']CookieValue["'][^>]*value=["']([^"']*)["']/i.exec(html) ||
                     /value=["']([^"']*)["'][^>]*id=["']CookieValue["']/i.exec(html);

  if (!tokenMatch || !valueMatch) return null;
  return { token: tokenMatch[1], cookieValue: valueMatch[1] };
}

/**
 * Extracts questions map from a Job object.
 * @param {any} jobObj
 * @returns {Record<string, string>}
 */
export function extractJobFields(jobObj) {
  const fields = {};
  if (Array.isArray(jobObj?.Questions)) {
    for (const q of jobObj.Questions) {
      if (q?.QuestionName && typeof q.Value === 'string') {
        fields[q.QuestionName] = q.Value.trim();
      }
    }
  }
  return fields;
}

/** @type {Provider} */
export default {
  id: 'brassring',

  detect(entry) {
    const b = resolveBrassringBoard(entry);
    if (!b) return null;
    return { url: `https://${b.host}/TGnewUI/Search/Home/Home?partnerid=${b.partner}&siteid=${b.site}` };
  },

  async fetch(entry, ctx) {
    const b = resolveBrassringBoard(entry);
    if (!b) {
      throw new Error(`brassring: cannot derive board for ${entry.name} — provide board "<host>.brassring.com?partnerid=<n>&siteid=<n>"`);
    }

    const homeUrl = assertBrassringUrl(`https://${b.host}/TGnewUI/Search/Home/Home?partnerid=${b.partner}&siteid=${b.site}`);
    const homeHtml = await fetchTextWithRetry(ctx, homeUrl, {
      headers: { accept: 'text/html' },
      redirect: 'error',
    });

    const tokens = extractTokens(homeHtml);
    if (!tokens) {
      throw new Error(`brassring: ${b.host} home page carries no verification token/session value`);
    }

    const apiUrl = assertBrassringUrl(`https://${b.host}/TgNewUI/Search/Ajax/ProcessSortAndShowMoreJobs`);
    const allJobs = [];
    const seenIds = new Set();
    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : MAX_PAGES;

    for (let page = 1; page <= ctxCap; page++) {
      if (page > 1) await sleep(INTER_REQUEST_DELAY_MS, ctx);

      const reqBody = {
        partnerId: b.partner,
        siteId: b.site,
        keyword: '',
        location: '',
        keywordCustomSolrFields: '',
        locationCustomSolrFields: '',
        linkId: '',
        Latitude: 0,
        Longitude: 0,
        facetfilterfields: { Facet: [] },
        powersearchoptions: { PowerSearchOption: [] },
        SortType: 'LastUpdated',
        pageNumber: page,
        encryptedSessionValue: tokens.cookieValue,
      };

      const resp = await fetchJsonWithRetry(ctx, apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          RFT: tokens.token,
          'X-Requested-With': 'XMLHttpRequest',
          Referer: homeUrl,
          accept: 'application/json',
        },
        body: JSON.stringify(reqBody),
        redirect: 'error',
      });

      const totalCount = typeof resp?.JobsCount === 'number' ? resp.JobsCount : null;
      const jobList = Array.isArray(resp?.Jobs?.Job) ? resp.Jobs.Job : [];

      for (const item of jobList) {
        const fields = extractJobFields(item);
        const reqid = fields['reqid'] || fields['AutoReq'];
        if (!reqid || seenIds.has(reqid)) continue;
        seenIds.add(reqid);

        const rawTitle = fields['jobtitle'] || fields['JobTitle'] || '';
        const title = decodeEntities(rawTitle).trim();
        if (!title) continue;

        const url = `https://${b.host}/TGnewUI/Search/home/HomeWithPreLoad?partnerid=${b.partner}&siteid=${b.site}&PageType=JobDetails&jobid=${reqid}`;

        const rawDesc = fields['jobdescription'] || fields['JobDescription'] || '';
        const description = rawDesc ? htmlToText(rawDesc) : '';

        // Form location from common fields if available
        const locParts = [fields['formtext8'], fields['formtext9'], fields['CityState']].filter(Boolean);
        const location = locParts.map(s => decodeEntities(String(s).trim())).join(', ');

        allJobs.push({
          title,
          url,
          company: entry.name,
          location,
          description,
        });
      }

      if (totalCount !== null && allJobs.length >= totalCount) break;
      if (jobList.length === 0) break;
    }

    return allJobs;
  },
};
