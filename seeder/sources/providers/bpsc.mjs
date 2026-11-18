// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Bihar Public Service Commission (BPSC) — Government of Bihar
// Official state public service commission responsible for civil services,
// engineering, medical faculty, teaching, and administrative appointments across Bihar.
//
// Endpoint: https://bpsc.bihar.gov.in/wp-admin/admin-ajax.php
// Robots.txt: 200 (Allowed).
// Access Method: HTTP POST JSON API via admin-ajax.php (action: fetch_category_data).
// Extraction: Direct PDF links from fields.home_view_download, text extracted via pdftotext, cached by URL hash.

import { fetchJsonWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen } from './_india-gov.mjs';
import { getPdfNoticeText, extractPostsCount, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const SITE = 'https://bpsc.bihar.gov.in';
const AJAX_URL = `${SITE}/wp-admin/admin-ajax.php`;
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Subcategories / titles that represent non-openings (results, DV attendance, answer keys, admit cards, cancellations)
const NON_OPENING_RE = /\b(?:results?|document\s+verification|dv\s+program|admit\s+cards?|answer\s+keys?|interview(?:\s+schedule)?|omr\s+sheets?|ineligible|absent\s+in\s+dv|cancell?ation|cancelled|withdrawn|postponement|marks?|cutoff|syllabus)\b/i;

/**
 * Parses BPSC admin-ajax category response into structured notices.
 * Exported for testing.
 * @param {any} json
 */
export function parseBpscNotices(json) {
  if (!json || typeof json !== 'object') return [];
  const posts = Array.isArray(json?.data?.posts) ? json.data.posts : [];
  const notices = [];
  const seen = new Set();

  for (const post of posts) {
    const fields = post?.fields || {};
    const subject = clean(fields?.home_subject_details);
    const subcat = clean(post?.subcategory);
    const rawAdvt = clean(fields?.home_advertisement_no);

    if (!subject) continue;

    // Filter out non-openings (results, DV attendance, cancellations, answer keys)
    if (NON_OPENING_RE.test(subcat) || NON_OPENING_RE.test(subject)) {
      continue;
    }

    // Direct PDF link from home_view_download HTML
    const downloadHtml = fields?.home_view_download || '';
    const pdfMatch = downloadHtml.match(/href="([^"]+\.pdf[^"]*)"/i);
    let pdfUrl = null;
    if (pdfMatch) {
      try {
        pdfUrl = new URL(decodeEntities(pdfMatch[1]).trim(), SITE).href;
      } catch {
        pdfUrl = null;
      }
    }

    // Normalised advertisement reference
    let advtNo = rawAdvt;
    if (advtNo.startsWith('(') && advtNo.endsWith(')')) {
      advtNo = advtNo.slice(1, -1).trim();
    }

    // Unique URL key
    const uniqueUrl = pdfUrl || `${SITE}/#advt-${encodeURIComponent(advtNo || fields?.home_date || subject.slice(0, 30))}`;
    if (seen.has(uniqueUrl)) continue;
    seen.add(uniqueUrl);

    // Published date: prefer ISO home_date (YYYY-MM-DD), fallback to date label
    let postedAt;
    if (fields?.home_date && /^\d{4}-\d{2}-\d{2}$/.test(fields.home_date)) {
      const [y, m, d] = fields.home_date.split('-').map(Number);
      postedAt = Date.UTC(y, m - 1, d);
    } else if (post?.date) {
      postedAt = parseIndianDate(post.date);
    }

    const postsCount = extractPostsCount(subject);

    // Title construction
    let title = subject;
    if (advtNo && !title.toLowerCase().includes(advtNo.toLowerCase())) {
      title = `${title} (${advtNo})`;
    }

    notices.push({
      title,
      subject,
      advtNo,
      pdfUrl: uniqueUrl,
      postedAt,
      postsCount,
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'bpsc',

  detect(entry) {
    if (entry?.provider === 'bpsc' || entry?.provider === 'bpsc-notices') return { url: SITE };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/bpsc\.bihar\.gov\.in/i.test(careersUrl)) return { url: SITE };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const now = Number(entry?.now || ctx?.now || Date.now());

    const bodyParams = new URLSearchParams({
      action: 'fetch_category_data',
      category: 'all',
      subcategory: 'all',
      page_group: 'home',
      page: '1',
      post_per_page: String(limit),
      search_term: '',
    });

    const json = await fetchJsonWithRetry(ctx, AJAX_URL, {
      method: 'POST',
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        'Referer': `${SITE}/`,
        'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Accept': 'application/json, text/javascript, */*; q=0.01',
      },
      body: bodyParams.toString(),
      timeoutMs: 30_000,
    });

    const parsed = parseBpscNotices(json);
    const openNotices = parsed.filter((n) => isOpen(n, now));
    const candidateNotices = openNotices.length ? openNotices : parsed;
    const sliced = candidateNotices.slice(0, limit);
    const jobs = [];

    for (const notice of sliced) {
      let pdfText = '';
      let deadline = undefined;
      let postsCount = notice.postsCount;

      if (notice.pdfUrl && notice.pdfUrl.endsWith('.pdf')) {
        const extraction = await getPdfNoticeText(notice.pdfUrl, ctx, {
          title: notice.title,
        });
        pdfText = extraction.text;
        if (extraction.deadline) deadline = extraction.deadline;
        if (!postsCount && extraction.postsCount) postsCount = extraction.postsCount;
      }

      // Check deadline expiry if extracted
      if (deadline !== undefined && !isOpen({ postedAt: notice.postedAt, closingAt: deadline }, now)) {
        continue;
      }

      const descLines = [
        notice.title,
        'Organization: Bihar Public Service Commission (BPSC)',
        notice.advtNo && `Advt. No.: ${notice.advtNo}`,
        postsCount !== undefined && `Posts: ${postsCount}`,
        notice.postedAt !== undefined && `Notice Date: ${formatDate(notice.postedAt)}`,
        deadline !== undefined && `Closing Date: ${formatDate(deadline)}`,
        notice.pdfUrl && `Official Notice: ${notice.pdfUrl}`,
        pdfText && `\nNotice Text:\n${pdfText.slice(0, 5000)}`,
      ].filter(Boolean);

      jobs.push({
        title: postsCount ? `${notice.title} (${postsCount} posts)` : notice.title,
        url: notice.pdfUrl,
        company: 'Bihar Public Service Commission (BPSC)',
        location: 'Patna, Bihar, India',
        country_code: 'IN',
        postedAt: notice.postedAt,
        closingAt: deadline,
        postsCount,
        description: descLines.join('\n'),
      });
    }

    return jobs;
  },
};
