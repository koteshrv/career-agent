// TalentRecruit: a posting URL is `<tenant>.talentrecruit.com/career-page?jobcode=<code>`
// (sources/providers/talentrecruit.mjs says why). The list API ships each row's full
// JD; the listing caps it at 4,000 chars, so a long one is read here by walking the
// same boxed list until the row with that code turns up. The whole list seen without
// it means the posting is gone.
import { API, apiHeaders, decrypt, resolveShortname } from '../providers/talentrecruit.mjs';
import { fetchJsonWithRetry, sleep } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

const PAGE_SIZE = 100;
const MAX_PAGES = 20;

export const hosts = ['talentrecruit.com'];

/** @returns {{shortname:string, code:string}|null} */
export function parseJobUrl(url) {
  try {
    const u = new URL(url);
    const shortname = resolveShortname({ careers_url: url });
    const code = u.searchParams.get('jobcode');
    return shortname && code && /^\/career-page\/?$/.test(u.pathname) ? { shortname, code } : null;
  } catch {
    return null;
  }
}

/** Pure: one list row -> JD text. */
export const rowText = row => joinParts([
  row?.title,
  [row?.joblocation || row?.city, row?.name].filter(Boolean).join(' | '),
  htmlToTextFull(row?.description),
  htmlToTextFull(row?.qualificationcriteria),
  htmlToTextFull(row?.additionalinformation),
]);

export default {
  id: 'talentrecruit',
  hosts,
  matches: job => parseJobUrl(job?.url) !== null,
  async fetch(job, ctx) {
    const { shortname, code } = parseJobUrl(job.url) ?? {};
    if (!shortname) return null;
    let seen = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      if (page > 0) await sleep(300, ctx);
      const boxed = await fetchJsonWithRetry(ctx, `${API}/template/job/list?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`,
        { headers: apiHeaders(shortname), redirect: 'error' }, { retries: 1 });
      const inner = (await decrypt(boxed, ctx))?.data?.data;
      const rows = Array.isArray(inner?.data) ? inner.data : null;
      if (!rows) return null;
      const hit = rows.find(r => String(r?.code ?? '') === code);
      if (hit) return { text: rowText(hit), closed: false };
      seen += rows.length;
      const total = Number(inner?.noOfTotalRecords?.count) || 0;
      if (rows.length < PAGE_SIZE || seen >= total) return { text: '', closed: true };
    }
    return null;
  },
};
