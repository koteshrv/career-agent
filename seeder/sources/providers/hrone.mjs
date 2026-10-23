// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// HROne career portal (career.hrone.cloud/career-portal?appId=..&dc=..&rqt=..&cc=..),
// used by Addverb and Infra.Market (their "Explore Opportunities" buttons go via
// hr1.to short links to this portal). The portal's own call is a public JSON
// POST to gateway.app.hrone.cloud/api/external/public/referral/CareerPosition/Details
// with `companyCode` (= `cc`) and `careerPortalType` (= `rqt`), paged 15 at a time;
// the portal also sends headers apikey (= `appId`) and domaincode (= `dc`).
// No auth. Tenant comes from `careers_url`, the full career.hrone.cloud portal URL
// (resolve a hr1.to short link once in a browser). Auto-detected on that host.
// Rows carry no description/date. An empty board answers [] (portal text:
// "CURRENTLY NO VACANCIES").
import { fetchJsonWithRetry, sleep } from './_http.mjs';

const API = 'https://gateway.app.hrone.cloud/api/external/public/referral/CareerPosition/Details';
const PAGE_SIZE = 15;
const MAX_PAGES = 60;

/** @param {string|undefined} careersUrl */
export function parseHronePortalUrl(careersUrl) {
  let u;
  try { u = new URL(String(careersUrl)); } catch { return null; }
  if (u.hostname !== 'career.hrone.cloud') return null;
  const cc = u.searchParams.get('cc');
  const rqt = u.searchParams.get('rqt');
  const appId = u.searchParams.get('appId');
  const dc = u.searchParams.get('dc');
  return cc && rqt && appId && dc ? { cc, rqt, appId, dc, portal: u.href } : null;
}

/** @param {any[]} rows @param {string} company @param {string} portal */
export function parseHroneRows(rows, company, portal) {
  if (!Array.isArray(rows)) throw new Error('hrone: expected an array from CareerPosition/Details');
  const jobs = [];
  for (const r of rows) {
    const title = typeof r?.jobTitle === 'string' ? r.jobTitle.trim() : '';
    const id = r?.encryptedPositionId;
    if (!title || !id) continue;
    jobs.push({
      title,
      url: `${portal}&positionId=${encodeURIComponent(id)}`,
      company,
      location: typeof r.preferredLocation === 'string' ? r.preferredLocation.trim() : '',
      ...(r.jobCode ? { jobCode: String(r.jobCode) } : {}),
      ...(r.seniorityName ? { department: String(r.seniorityName).trim() } : {}), // HROne labels the job function "seniorityName"
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'hrone',
  detect: (entry) => (parseHronePortalUrl(entry?.careers_url) ? { url: entry.careers_url } : null),
  async fetch(entry, ctx) {
    const t = parseHronePortalUrl(entry.careers_url);
    if (!t) throw new Error('hrone: careers_url must be the full career.hrone.cloud/career-portal?appId=..&rqt=..&cc=.. URL');
    const all = [];
    const seen = new Set();
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = JSON.stringify({
        departmentCode: '', companyCode: t.cc, careerPortalType: t.rqt, jobTitle: '', employmentType: '', seniorityName: '',
        jobFunction: '', company: '', businessUnitCode: '', department: '', subDepartment: '', gradeCode: '', designationCode: '',
        levelCode: '', branchCode: '', subBranchCode: '', regionCode: '', locationId: '', experience: '', qualification: '',
        skillsName: '', urgentOpening: '', jobPosted: '0', isShortUrl: false, pagination: { pageNumber: page, pageSize: PAGE_SIZE },
        nationality: '', preferredLocationId: '',
      });
      const rows = await fetchJsonWithRetry(ctx, API, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', apikey: t.appId, domaincode: t.dc, accessmode: 'W', 'x-requested-with': 'https://career.hrone.cloud', referer: 'https://career.hrone.cloud/' }, body, redirect: 'error' });
      const jobs = parseHroneRows(rows, entry.name || 'HROne', t.portal);
      let fresh = 0;
      for (const j of jobs) if (!seen.has(j.url)) { seen.add(j.url); all.push(j); fresh++; }
      if (rows.length < PAGE_SIZE || !fresh) break;
      await sleep(200, ctx);
    }
    return all;
  },
};
