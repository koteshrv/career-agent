// Amazon: the page's nav is what the generic scrape kept. The JD lives in
// <div id="job-detail-body"> (Description / Basic / Preferred qualifications), before the sidebar.
import { fetchTextWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull } from './_text.mjs';

export const hosts = ['amazon.jobs'];
const ID_RE = /^https:\/\/(?:www\.)?amazon\.jobs\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?jobs\/(\d+)/i;

/** @param {string} html page HTML -> JD text ('' when the body block is absent) */
export function amazonToText(html) {
  const start = html.indexOf('id="job-detail-body"');
  if (start < 0) return '';
  const end = html.indexOf('<div class="sidebar"', start);
  const body = html.slice(html.indexOf('>', start) + 1, end > 0 ? end : undefined)
    .replace(/<h2[^>]*>/gi, '<br/><br/><b>').replace(/<\/h2>/gi, '</b><br/>');
  return htmlToTextFull(body).replace(/\s*\bnull\s*$/, '').trim();
}

export default {
  id: 'amazon',
  hosts,
  matches: job => ID_RE.test(job.url || ''),
  async fetch(job, ctx) {
    const url = job.url.split(/[?#]/)[0];
    let html;
    try {
      html = await fetchTextWithRetry(ctx, url, { timeoutMs: 15000, redirect: 'manual' });
    } catch (err) {
      if (err.status === 404 || err.status === 410) return { text: '', closed: true };
      // A job that was removed redirects away from /jobs/<id>/...; a live one never does.
      if (err.status >= 300 && err.status < 400) return { text: '', closed: true };
      throw err;
    }
    const title = job.title ? `${job.title}\n\n` : '';
    const text = amazonToText(html);
    return text ? { text: title + text } : null;
  },
};
