// SmartRecruiters: 62% of the enumerated tier (151k postings) on ONE host, and the
// only enumerated provider whose list payload carries no description - so every
// posting otherwise cost a full page fetch against jobs.smartrecruiters.com.
// api.smartrecruiters.com/v1/companies/<slug>/postings/<id> returns the whole JD,
// and both the slug and the id are already in the posting URL.
import { fetchJsonWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

const RE = /^https:\/\/jobs\.smartrecruiters\.com\/([^/?#]+)\/(\d+)/i;
const parse = url => RE.exec(url || '');

export const hosts = ['jobs.smartrecruiters.com'];

// jobAd.sections is an object (companyDescription, jobDescription, qualifications,
// additionalInformation, videos, ...). Fixed order so the JD reads the same whatever
// order the API serves, job description first (the company blurb is marketing);
// anything unknown is kept after the known ones rather than dropped.
const ORDER = ['jobDescription', 'qualifications', 'additionalInformation', 'companyDescription'];

/** @param {any} d - a v1 postings payload @returns {string} */
export function srToText(d) {
  const sections = (d && d.jobAd && d.jobAd.sections) || {};
  const keys = [
    ...ORDER.filter(k => k in sections),
    ...Object.keys(sections).filter(k => !ORDER.includes(k)),
  ];
  const parts = keys.map(k => {
    const body = htmlToTextFull(sections[k] && sections[k].text);
    if (!body) return '';  // `videos` carries only urls
    const heading = ((sections[k] && sections[k].title) || '').trim();
    return heading ? `${heading}\n${body}` : body;
  });
  const body = joinParts(parts);
  // No sections at all is not a JD: '' lets the page tiers try instead of
  // handing back a one-line "title" that the quality gate would reject anyway.
  return body ? joinParts([d && d.name, body]) : '';
}

export default {
  id: 'smartrecruiters',
  hosts,
  matches: job => !!parse(job.url),
  async fetch(job, ctx) {
    const [, slug, id] = parse(job.url);
    let d;
    try {
      d = await fetchJsonWithRetry(ctx, `https://api.smartrecruiters.com/v1/companies/${slug}/postings/${id}`, { timeoutMs: 15000 });
    } catch (err) {
      if (err.status === 404 || err.status === 410) return { text: '', closed: true };
      throw err;
    }
    if (d && d.active === false) return { text: '', closed: true };
    const text = srToText(d);
    return text ? { text } : null;  // no sections: let the page tiers try
  },
};
