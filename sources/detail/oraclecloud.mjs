// Oracle HCM Candidate Experience (*.oraclecloud.com): the job page is an SPA shell; the
// recruitingCEJobRequisitionDetails REST resource returns the posting sections.
import { fetchJsonWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['oraclecloud.com'];
// The requisition id is NOT always numeric: tenants publish their own codes
// (Hexaware "BPL_004", EXL "EXL-LAM-1486325"). A digits-only id made matches()
// false for those, which skipped the whole detail tier for the entire tenant.
const RE = /^https:\/\/([^/]+\.oraclecloud\.com)\/hcmUI\/CandidateExperience\/(?:[^/]+\/)?sites\/([^/]+)\/(?:job|requisitions\/preview)\/([\w.-]+)/i;
const parse = url => RE.exec(url || '');

const section = (heading, html) => {
  const t = htmlToTextFull(html);
  return !t ? '' : new RegExp(`^${heading}\\b`, 'i').test(t) ? t : `${heading}\n${t}`;
};

export function oracleToText(it) {
  const desc = htmlToTextFull(it.ExternalDescriptionStr);
  const short = htmlToTextFull(it.ShortDescriptionStr);
  const body = joinParts([
    // ShortDescriptionStr is a teaser, usually a prefix of the full description.
    short && !desc.includes(short.slice(0, 80)) ? short : '',
    desc,
    htmlToTextFull(it.OrganizationDescriptionStr),
    section('Responsibilities', it.ExternalResponsibilitiesStr),
    section('Qualifications', it.ExternalQualificationsStr),
    htmlToTextFull(it.CorporateDescriptionStr),
  ]);
  // Some tenants (Kotak) publish title-only requisitions: a bare title is not a JD.
  return body && joinParts([it.Title, body]);
}

export default {
  id: 'oraclecloud',
  hosts,
  matches: job => !!parse(job.url),
  async fetch(job, ctx) {
    const [, host, site, id] = parse(job.url);
    const url = `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails`
      + `?expand=all&onlyData=true&finder=${encodeURIComponent(`ById;Id="${id}",siteNumber=${site}`)}`;
    try {
      const r = await fetchJsonWithRetry(ctx, url, { timeoutMs: 15000, headers: { accept: 'application/json' } });
      const it = r?.items?.[0];
      if (!it) return { text: '', closed: true }; // unknown / unposted requisition
      // The job page renders from this same resource, so a title-only requisition
      // (Kotak publishes thousands) has no JD on the page either: `final` stops the
      // fetcher rendering it in Playwright, which only ever timed out or found nothing.
      return { text: oracleToText(it), final: true };
    } catch (err) {
      if (err.status === 404 || err.status === 410) return { text: '', closed: true };
      throw err;
    }
  },
};
