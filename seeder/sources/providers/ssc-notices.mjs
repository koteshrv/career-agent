// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Staff Selection Commission (SSC) — Government of India
// Official recruitment portal for Group B and Group C central government positions.
//
// Endpoint: https://ssc.gov.in/api/general-website/portal/notice-boards
// Robots.txt: 404 (nginx) / Allowed.
// API: Open REST JSON endpoint used by official frontend.
// Attachments: Downloadable digital PDFs from /api/attachment/uploads/masterData/NoticeBoards/*
// Extraction: Full digital PDF text extracted via pdftotext, cached by URL hash.

import { fetchJsonWithRetry } from './_http.mjs';
import { formatDate } from './_india-gov.mjs';
import { getPdfNoticeText, extractPostsCount, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const BASE_URL = 'https://ssc.gov.in';
const API_URL = `${BASE_URL}/api/general-website/portal/notice-boards`;
const DEFAULT_MAX_NOTICES = 50;

/**
 * Normalizes SSC attachment path into absolute PDF URL.
 * @param {string} rawPath
 */
export function sscAttachmentUrl(rawPath) {
  if (!rawPath) return null;
  const normalized = String(rawPath).replace(/\\/g, '/').replace(/^\/+/, '');
  return `${BASE_URL}/api/attachment/${encodeURI(normalized)}`;
}

/**
 * Parses SSC notice-board response into structured notice items.
 * Exported for testing.
 * @param {any} json
 */
export function parseSscNoticeBoard(json) {
  if (!json || typeof json !== 'object') return [];
  const items = Array.isArray(json?.data) ? json.data : [];
  const notices = [];

  for (const item of items) {
    const id = item?.id;
    const headline = String(item?.headline || '').replace(/\s+/g, ' ').trim();
    if (!id || !headline) continue;

    const postedAt = item?.createdAt ? new Date(item.createdAt).getTime() : undefined;
    const closingAt = item?.endDate ? new Date(item.endDate).getTime() : undefined;

    const attachments = Array.isArray(item?.attachments) ? item.attachments : [];
    const pdfAtt = attachments.find((a) => a?.fileName?.toLowerCase()?.endsWith('.pdf') || a?.type === 'application/pdf') || attachments[0];

    const pdfUrl = pdfAtt?.path ? sscAttachmentUrl(pdfAtt.path) : null;
    const postsCount = extractPostsCount(headline);

    notices.push({
      id,
      headline,
      pdfUrl,
      fileName: pdfAtt?.fileName || null,
      postedAt: isNaN(postedAt) ? undefined : postedAt,
      closingAt: isNaN(closingAt) ? undefined : closingAt,
      postsCount,
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'ssc-notices',

  detect(entry) {
    if (entry?.provider === 'ssc-notices') return { url: API_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/ssc\.gov\.in/i.test(careersUrl)) return { url: API_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : Math.min(50, maxNotices);

    const query = new URLSearchParams({
      page: '1',
      limit: String(limit),
      key: 'createdAt',
      order: 'DESC',
      isPaginationRequired: 'true',
      isAttachment: 'true',
      language: 'english',
      attributes: 'id,headline,contentType,startDate,endDate,language,createdAt',
    });

    const fullUrl = `${API_URL}?${query.toString()}`;
    const data = await fetchJsonWithRetry(ctx, fullUrl, {
      timeoutMs: 30_000,
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'application/json, text/plain, */*',
      },
    });

    const parsedNotices = parseSscNoticeBoard(data);
    const jobs = [];

    for (const notice of parsedNotices) {
      const noticeUrl = notice.pdfUrl || `${BASE_URL}/portal/notice-board#${notice.id}`;
      let pdfText = '';
      let deadline = notice.closingAt;
      let postsCount = notice.postsCount;

      if (notice.pdfUrl) {
        const extraction = await getPdfNoticeText(notice.pdfUrl, ctx, {
          title: notice.headline,
        });
        pdfText = extraction.text;
        if (!deadline && extraction.deadline) deadline = extraction.deadline;
        if (!postsCount && extraction.postsCount) postsCount = extraction.postsCount;
      }

      const descLines = [
        notice.headline,
        'Organization: Staff Selection Commission (SSC)',
        postsCount !== undefined && `Posts: ${postsCount}`,
        notice.postedAt !== undefined && `Notice Date: ${formatDate(notice.postedAt)}`,
        deadline !== undefined && `Closing Date: ${formatDate(deadline)}`,
        notice.pdfUrl && `Official Notice PDF: ${notice.pdfUrl}`,
        pdfText && `\nNotice Text:\n${pdfText.slice(0, 5000)}`,
      ].filter(Boolean);

      jobs.push({
        title: postsCount ? `${notice.headline} (${postsCount} posts)` : notice.headline,
        url: noticeUrl,
        company: 'Staff Selection Commission (SSC)',
        location: 'India',
        postedAt: notice.postedAt,
        closingAt: deadline,
        postsCount,
        description: descLines.join('\n'),
      });
    }

    return jobs;
  },
};
