// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Accenture (ElasticSearch /findjobs API)
// Auto-detects from accenture careers url e.g. https://www.accenture.com/in-en/careers/jobsearch

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { report } from './_slicing.mjs';
import { htmlToTextFull } from '../detail/_text.mjs';

const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 100;
const MAX_PAGES_CAP = 1500;
const INTER_PAGE_DELAY_MS = 250;
// A page is ~1.3 MB (full JD per row) and takes over a second. The India site
// alone holds ~29,000 postings (290+ pages), so pages are fetched a few at a
// time to finish inside the caller's 300 s timeout.
const CONCURRENCY = 3;
const PAGE_TIMEOUT_MS = 30_000;
const TIME_BUDGET_MS = 720_000;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** @type {Provider} */
export default {
  id: 'accenture',
  detect(entry) {
    if (!entry?.careers_url) {
      if (entry?.provider === 'accenture') return { url: 'https://www.accenture.com/us-en/careers/jobsearch' };
      return null;
    }
    try {
      const u = new URL(entry.careers_url);
      if (u.hostname === 'www.accenture.com' && u.pathname.includes('/careers')) {
        return { url: entry.careers_url };
      }
    } catch {
      // malformed url
    }
    return null;
  },
  async fetch(entry, ctx) {
    const ctxMaxPages = Number(ctx?.maxPages);
    const ctxCap = ctxMaxPages > 0 ? ctxMaxPages : Infinity;
    const pagesToFetch = Math.min(resolveMaxPages(entry), ctxCap);

    let siteLang = entry.accenture?.siteLang || 'us-en';
    if (entry?.careers_url) {
      try {
        const u = new URL(entry.careers_url);
        // e.g. /in-en/careers/...
        const parts = u.pathname.split('/');
        if (parts.length > 1 && parts[1].includes('-')) {
          siteLang = parts[1];
        }
      } catch {
        // use default
      }
    }

    const keywords = Array.isArray(entry?.keywords) && entry.keywords.length > 0
      ? entry.keywords
      : [''];

    let jobs = [];
    let truncated = false; // any early stop (error, time budget, page cap) is a partial board, not a complete one
    const started = Date.now();

    const fetchPage = (kw, page) => {
      const payload = new FormData();
      payload.append('startIndex', (page * PAGE_SIZE).toString());
      payload.append('maxResultSize', PAGE_SIZE.toString());
      payload.append('jobKeyword', kw);
      payload.append('jobCountry', '');
      payload.append('jobLanguage', '');
      payload.append('countrySite', siteLang);
      payload.append('sortBy', '2'); // recent
      payload.append('searchType', 'vectorSearch');
      payload.append('enableQueryBoost', 'true');
      payload.append('minScore', '0.6');
      payload.append('getFeedbackJudgmentEnabled', 'true');
      payload.append('useCleanEmbedding', 'true');
      payload.append('score', 'true');
      payload.append('totalHits', 'true');
      payload.append('debugQuery', 'false');
      payload.append('jobFilters', '[]');
      return fetchJsonWithRetry(ctx, 'https://www.accenture.com/api/accenture/elastic/findjobs', {
        method: 'POST',
        body: payload,
        redirect: 'error',
        timeoutMs: PAGE_TIMEOUT_MS,
      });
    };

    for (const kw of keywords) {
      let page = 0;
      let done = false;

      // The API's totalHits stops counting at 10,000, so the end of the list is
      // only known when a short or empty page arrives: walk in small batches.
      while (page < pagesToFetch && !done) {
        if (page > 0 || kw !== keywords[0]) await sleep(INTER_PAGE_DELAY_MS, ctx);
        if (Date.now() - started > TIME_BUDGET_MS) {
          console.warn(`[accenture] stopped at page ${page} after ${Math.round(TIME_BUDGET_MS / 1000)}s to stay inside the caller's timeout (keeping ${jobs.length} jobs)`);
          truncated = true;
          break;
        }

        const batch = [];
        for (let p = page; p < Math.min(page + CONCURRENCY, pagesToFetch); p++) batch.push(p);
        const results = await Promise.allSettled(batch.map((p) => fetchPage(kw, p)));

        for (let i = 0; i < results.length; i++) {
          const res = results[i];
          if (res.status === 'rejected') {
            if (ctx.maxPages) throw res.reason; // propagate probe errors
            console.warn(`[accenture] fetch error on keyword "${kw}", page ${batch[i]}:`, res.reason);
            done = true; // keep partial jobs
            truncated = true;
            break;
          }
          const rows = Array.isArray(res.value?.data) ? res.value.data : [];
          for (const item of rows) {
            if (!item.title || !item.jobDetailUrl) continue;

            let url = item.jobDetailUrl.replace('{0}', siteLang);
            if (url.startsWith('/')) {
              url = 'https://www.accenture.com' + url;
            }

            let postedAt = undefined;
            if (item.updateDate) {
              const parsed = Date.parse(item.updateDate);
              if (!Number.isNaN(parsed)) {
                postedAt = parsed;
              }
            }

            const cities = Array.isArray(item.location) ? item.location.filter(Boolean).join(' | ') : (item.feedCity || '');
            jobs.push({
              title: item.title,
              url,
              company: 'Accenture',
              location: [cities, item.country].filter(Boolean).join(', '),
              postedAt,
              // The row's full JD (the page's JSON-LD description is the same HTML),
              // uncapped: detail/accenture.mjs only has to fetch the backlog.
              ...(item.jobDescription ? { description: htmlToTextFull(item.jobDescription) } : {}),
            });
          }
          if (rows.length < PAGE_SIZE) {
            done = true; // last page
            break;
          }
        }

        page += batch.length;
      }

      if (!done) truncated = true;
      if (!done && page === resolveMaxPages(entry) && !ctxMaxPages) {
        console.warn(`[accenture] raise max_pages on this entry, capped at ${page}`);
      }
    }

    // Dedup jobs just in case keywords overlap
    const seen = new Set();
    const deduped = [];
    for (const job of jobs) {
      if (!seen.has(job.url)) {
        seen.add(job.url);
        deduped.push(job);
      }
    }
    
    return truncated ? report(deduped, { truncated: true }) : deduped;
  }
};
