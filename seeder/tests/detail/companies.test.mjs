// Company-specific career sites: Accenture, Axis Bank (RippleHire), ByteDance, EPAM,
// Google, Infosys. Fixtures are captured responses, trimmed, with contact fields removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import accenture, { accentureToText } from '../../sources/detail/accenture.mjs';
import ripplehire, { parseRippleHireJob } from '../../sources/detail/ripplehire.mjs';
import bytedance, { parseByteDanceJob } from '../../sources/detail/bytedance.mjs';
import epam, { parseEpamPage, epamToText } from '../../sources/detail/epam.mjs';
import google, { parseGoogleRpc, googleJobToText } from '../../sources/detail/google.mjs';
import infosys, { parseInfosysJob } from '../../sources/detail/infosys.mjs';
import { amazonRowToText } from '../../sources/providers/amazon.mjs';

const fx = n => readFileSync(new URL(`../fixtures/detail/${n}`, import.meta.url), 'utf8');
const fxJson = n => JSON.parse(fx(n));
const httpErr = status => Object.assign(new Error(`HTTP ${status}`), { status });
const ctx = reply => ({ calls: [], sleep: async () => {},
  fetchJson(u, o) { this.calls.push({ u, o }); if (reply instanceof Error) throw reply; return reply; },
  fetchText(u, o) { this.calls.push({ u, o }); if (reply instanceof Error) throw reply; return reply; } });
const NO_MARKUP = /<\/?[a-z][^>]*>|&nbsp;|&amp;|&lt;/i;

// ---- Accenture ----
const ACC = 'https://www.accenture.com/in-en/careers/jobdetails?id=ATCI-5816189-S2072200_en&title=Packaged%2FSaaS+Application+Engineer';

test('accenture: matches jobdetails?id= on any locale only', () => {
  assert.ok(accenture.matches({ url: ACC }));
  assert.ok(accenture.matches({ url: 'https://www.accenture.com/us-en/careers/jobdetails?id=R00345_en' }));
  assert.ok(!accenture.matches({ url: 'https://www.accenture.com/in-en/careers/jobsearch' }));
  assert.ok(!accenture.matches({ url: 'https://www.accenture.com/in-en/careers/jobdetails' }));
  assert.ok(!accenture.matches({ url: 'https://evil.com/in-en/careers/jobdetails?id=1' }));
});

test('accenture: JSON-LD description, no fraud-notice/EEO boilerplate or chrome', async () => {
  const c = ctx(fx('accenture-job.html'));
  const r = await accenture.fetch({ url: ACC + '#top' }, c);
  assert.equal(c.calls[0].u, ACC);
  assert.equal(c.calls[0].o.redirect, 'manual');
  assert.match(r.text, /^Packaged\/SaaS Application Engineer\n\nProject Role : Packaged\/SaaS Application Engineer\n/);
  assert.match(r.text, /Roles & Responsibilities:\n- Expected to be an SME/);
  assert.match(r.text, /A 15 years full time education is required\.$/);
  assert.doesNotMatch(r.text, /Important Notice|Equal Employment|Life at Accenture/);
  assert.doesNotMatch(r.text, NO_MARKUP);
  assert.equal(accentureToText('<html><body>no ld</body></html>'), null);
});

test('accenture: the 301 to /careers/jobsearch (and 404) is closed; other errors propagate', async () => {
  assert.deepEqual(await accenture.fetch({ url: ACC }, ctx(httpErr(301))), { text: '', closed: true });
  assert.deepEqual(await accenture.fetch({ url: ACC }, ctx(httpErr(404))), { text: '', closed: true });
  await assert.rejects(accenture.fetch({ url: ACC }, ctx(httpErr(403))), /403/);
});

// ---- RippleHire (Axis Bank) ----
const RH = 'https://axisbank.ripplehire.com/candidate/?token=WIXhCuz0XRZ7H0GZCwjJ&lang=en&source=CAREERSITE#detail/job/774021';

test('ripplehire: matches <tenant>.ripplehire.com board links with a token and #detail/job/<id>', () => {
  assert.ok(ripplehire.matches({ url: RH }));
  assert.ok(!ripplehire.matches({ url: RH.replace('#detail/job/774021', '') }));
  assert.ok(!ripplehire.matches({ url: RH.replace('token=WIXhCuz0XRZ7H0GZCwjJ&', '') }));
  assert.ok(!ripplehire.matches({ url: RH.replace('axisbank.ripplehire.com', 'ripplehire.com.evil.io') }));
});

test('ripplehire: GETs candidatejobdetail as JSON; title, facts, stripped JD', async () => {
  const c = ctx(fxJson('ripplehire-job.json'));
  const r = await ripplehire.fetch({ url: RH }, c);
  assert.equal(c.calls[0].u, 'https://axisbank.ripplehire.com/candidate/candidatejobdetail?token=WIXhCuz0XRZ7H0GZCwjJ&jobSeq=774021&source=CAREERSITE&lang=en');
  assert.equal(c.calls[0].o.headers.accept, 'application/json');
  assert.equal(r.final, true);  // the record the page renders
  assert.match(r.text, /^RB-LS: Business Development Associate\n\nLocation: New Delhi \| Experience: 1 - 3 Years\n\nAbout Liability Sales\n/);
  assert.doesNotMatch(r.text, /Refer to the Job Description/);  // placeholder skills dropped
  assert.doesNotMatch(r.text, NO_MARKUP);
});

test('ripplehire: CLOSED status or another jobSeq is closed; no JD is a final empty answer; 500 propagates', async () => {
  const d = fxJson('ripplehire-job.json');
  assert.deepEqual(parseRippleHireJob({ jobVO: { ...d.jobVO, jobStatus: 'CLOSED' } }, '774021'), { text: '', closed: true });
  assert.deepEqual(parseRippleHireJob(d, '1'), { text: '', closed: true });
  assert.deepEqual(await ripplehire.fetch({ url: RH }, ctx({ jobVO: { ...d.jobVO, jobDesc: '' } })), { text: '', final: true });
  await assert.rejects(ripplehire.fetch({ url: RH }, ctx(httpErr(500))), /500/);
});

// ---- ByteDance ----
const BD = 'https://jobs.bytedance.com/experienced/position/7543621875991480594/detail';

test('bytedance: matches experienced/position/<id>[/detail]', () => {
  assert.ok(bytedance.matches({ url: BD }));
  assert.ok(bytedance.matches({ url: BD.replace('/detail', '') }));
  assert.ok(!bytedance.matches({ url: 'https://jobs.bytedance.com/experienced/position' }));
  assert.ok(!bytedance.matches({ url: 'https://jobs.bytedance.com.evil.io/experienced/position/1/detail' }));
});

test('bytedance: job/posts API without recommendations; headed description + requirement', async () => {
  const c = ctx(fxJson('bytedance-job.json'));
  const r = await bytedance.fetch({ url: BD }, c);
  assert.equal(c.calls[0].u, 'https://jobs.bytedance.com/api/v1/job/posts/7543621875991480594?portal_type=2&with_recommend=false');
  assert.match(c.calls[0].o.headers['user-agent'], /Macintosh/);  // the site 405s a Windows UA
  assert.match(r.text, /^商业战略分析专家-国际化\n\n北京 \| 正式 \| 战略 \| 职位 ID：A191745\n\n职位描述\n1、行业趋势研究/);
  assert.match(r.text, /\n\n职位要求\n1、具备扎实的定量/);
  assert.doesNotMatch(r.text, /相关职位/);
});

test('bytedance: no job_post_detail is closed; an API error code throws', () => {
  assert.deepEqual(parseByteDanceJob({ code: 0, data: { recommend_job_post_List: [] }, message: 'ok' }, '1'), { text: '', closed: true });
  assert.throws(() => parseByteDanceJob({ code: 1001, data: null }, '1'), /code=1001/);
  assert.deepEqual(parseByteDanceJob({ code: 0, data: { job_post_detail: { id: '1', title: 'x' } } }, '1'), { text: '', final: true });
});

// ---- EPAM ----
const EP = 'https://careers.epam.com/en/vacancy/senior-software-engineer-java-with-cloud-aws-bltznmh5fon4ul9jlev_en';

test('epam: matches /<lang>/vacancy/<slug>', () => {
  assert.ok(epam.matches({ url: EP }));
  assert.ok(epam.matches({ url: 'https://careers.epam.com/ua/vacancy/x-blt1_uk' }));
  assert.ok(!epam.matches({ url: 'https://careers.epam.com/en/jobs' }));
});

test('epam: __NEXT_DATA__ job -> intro + Responsibilities/Requirements/Nice to have', async () => {
  const c = ctx(fx('epam-job.html'));
  const r = await epam.fetch({ url: EP }, c);
  assert.equal(c.calls[0].o.redirect, 'manual');
  assert.match(r.text, /^Senior Software Engineer - Java with Cloud - AWS\n\nWe are looking for a Senior Software Engineer/);
  assert.match(r.text, /\n\nResponsibilities\n- Design and build scalable/);
  assert.match(r.text, /\n\nRequirements\n- Proven 6-8 years/);
  assert.match(r.text, /\n\nNice to have\n- Bachelor's degree/);
  assert.doesNotMatch(r.text, /Careers Jobs Blog/);
  assert.doesNotMatch(r.text, NO_MARKUP);
});

test('epam: the 308 to /jobs or an expired record is closed; listing rows use the same builder', async () => {
  assert.deepEqual(await epam.fetch({ url: EP }, ctx(httpErr(308))), { text: '', closed: true });
  const html = fx('epam-job.html').replace('"is_expired": false', '"is_expired": true');
  assert.deepEqual(parseEpamPage(html), { text: '', closed: true });
  assert.equal(parseEpamPage('<html></html>'), null);
  assert.equal(epamToText({ description: '<p>Intro</p>', category: { requirements: ['A', 'B'], technologies: null } }), 'Intro\n\nRequirements\n- A\n- B');
});

// ---- Google ----
const GG = 'https://www.google.com/about/careers/applications/jobs/results/131138433534829254';

test('google: matches results/<id>[-slug]', () => {
  assert.ok(google.matches({ url: GG }));
  assert.ok(google.matches({ url: GG + '-senior-software-engineer?loc=SG' }));
  assert.ok(!google.matches({ url: 'https://www.google.com/about/careers/applications/jobs/results' }));
});

test('google: POSTs the sf9Qmf RPC the page embeds; about + responsibilities + qualifications', async () => {
  const c = ctx(fx('google-rpc.txt'));
  const r = await google.fetch({ url: GG }, c);
  assert.match(c.calls[0].u, /batchexecute\?rpcids=sf9Qmf$/);
  assert.equal(c.calls[0].o.method, 'POST');
  assert.equal(decodeURIComponent(c.calls[0].o.body), 'f.req=[[["sf9Qmf","[\\"131138433534829254\\"]",null,"generic"]]]');
  assert.match(r.text, /^Senior Software Engineer, Ask Google Pay\n\nGoogle's software engineers develop/);
  assert.match(r.text, /\n\nResponsibilities\n- Build and maintain key surfaces/);
  assert.match(r.text, /Minimum qualifications:\n+- Bachelor's degree/);
  assert.doesNotMatch(r.text, NO_MARKUP);
});

test('google: NOT_FOUND status is closed; the list row builds the same JD', () => {
  const nf = `)]}'\n\n[["wrb.fr","sf9Qmf",null,null,null,[5,null,[]],"generic"],["di",102]]`;
  assert.deepEqual(parseGoogleRpc(nf, '1'), { text: '', closed: true });
  const row = JSON.parse(JSON.parse(fx('google-rpc.txt').replace(/^\)\]\}'\s*/, ''))[0][2])[0];
  assert.equal(parseGoogleRpc(fx('google-rpc.txt'), '131138433534829254').text, `${row[1]}\n\n${googleJobToText(row)}`);
});

// ---- Infosys ----
const INF = 'https://career.infosys.com/jobdesc?jobReferenceCode=INFSYS-EXTERNAL-254376';

test('infosys: getJobDesc by reference code; sections keep their own line breaks', async () => {
  assert.ok(!infosys.matches({ url: 'https://career.infosys.com/joblist' }));
  const c = ctx(fxJson('infosys-job.json'));
  const r = await infosys.fetch({ url: INF }, c);
  assert.equal(c.calls[0].u, 'https://intapgateway.infosysapps.com/careersci/search/intapjbsrch/getJobDesc?referenceCode=INFSYS-EXTERNAL-254376');
  assert.match(r.text, /^Informatics_IICS_Developer\n\nRole: Lead Consultant \| Unit: Data & Analytics Unit \| Location: BANGALORE, India \| Experience: 9-11 years\n\nWe are seeking/);
  assert.match(r.text, /\n\nResponsibilities\n•\t9\+ years Experience on Informatica Power Center, IICS and PL\/SQL\.\s*\n•\tMust have/);
  assert.match(r.text, /\n\nEducational Requirements\nMaster Of Comp\. Applications/);
});

test('infosys: the all-null answer for an unknown code is closed; a title-only record is final', () => {
  assert.deepEqual(parseInfosysJob({ postingId: 0, requisitionId: 0, postingTitle: null }), { text: '', closed: true });
  assert.deepEqual(parseInfosysJob({ postingId: 7, postingTitle: 'Analyst' }), { text: '', final: true });
});

// ---- Amazon search row (listing carries the JD inline) ----
test('amazon listing: description + basic + preferred qualifications as headed sections', () => {
  const t = amazonRowToText({ description: 'Own <b>finance</b> ops.', basic_qualifications: '- 1+ years<br/>- SQL', preferred_qualifications: '' });
  assert.equal(t, 'Description\nOwn finance ops.\n\nBasic Qualifications\n- 1+ years\n- SQL');
});
