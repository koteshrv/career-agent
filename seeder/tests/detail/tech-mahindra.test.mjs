import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import tm, { jobCode, parseTechMahindraJob, postbackBody } from '../../sources/detail/tech-mahindra.mjs';

const read = f => readFileSync(new URL(`../fixtures/detail/${f}`, import.meta.url), 'utf8');
const SEARCH = read('techmahindra-search.html');
const JOB = read('techmahindra-job.html');
const URL1 = 'https://careers.techmahindra.com/CurrentOpportunity.aspx?JobCode=96639';
const NOW = Date.parse('2026-10-18');

test('matches only CurrentOpportunity.aspx?JobCode=<digits>', () => {
  assert.equal(jobCode(URL1), '96639');
  assert.equal(tm.matches({ url: URL1 }), true);
  assert.equal(tm.matches({ url: 'https://careers.techmahindra.com/CurrentOpportunity.aspx' }), false);
  assert.equal(tm.matches({ url: 'https://evil.example/CurrentOpportunity.aspx?JobCode=1' }), false);
});

test('postback body: first card button, its HdnJobCode overridden, viewstate carried', () => {
  const b = new URLSearchParams(postbackBody(SEARCH, '96639'));
  assert.equal(b.get('ctl00$ContentPlaceHolder1$DataListRecommended$ctl00$HdnJobCode'), '96639');
  assert.equal(b.get('ctl00$ContentPlaceHolder1$DataListRecommended$ctl00$btn_jobs'), 'Apply/Shortlist');
  assert.equal(b.get('__VIEWSTATE'), 'VS+trimmed/==');
  assert.equal(b.get('__EVENTVALIDATION'), 'EV+trimmed/==');
  assert.equal(b.get('__ASYNCPOST'), 'true');
  assert.equal(postbackBody('<html></html>', '1'), null);
});

test('parse: title, degree line, facts and the job summary; share widget dropped', () => {
  const r = parseTechMahindraJob(JOB, 'AI Architect', NOW);
  assert.equal(r.closed, false);
  assert.match(r.text, /^AI Architect\n\nA Bachelor’s or Higher Degree/);
  assert.match(r.text, /- Skill Set : AI and Gen AI Architecture/);
  assert.match(r.text, /Responsibilities:/);
  assert.doesNotMatch(r.text, /Recommend to friend|Your Name|</i);
});

test('parse: another job title, no JD section or a past expiry date', () => {
  assert.equal(parseTechMahindraJob(JOB, 'Lead System Architect', NOW), null);
  const gone = '<label id="ctl00_ContentPlaceHolder1_lblDesignationName">X</label> This job does not belong to your country';
  assert.deepEqual(parseTechMahindraJob(gone, 'X'), { text: '', closed: true });  // delisted posting
  assert.equal(parseTechMahindraJob(gone, 'Y'), null);  // some other job's page: unknown
  assert.equal(parseTechMahindraJob('<label id="ctl00_ContentPlaceHolder1_lblDesignationName">X</label>', 'X'), null);
  assert.equal(parseTechMahindraJob(JOB, '', Date.parse('2026-11-05')).closed, true);
});

test('fetch: GET search page, POST the card with cookies, GET JobDetails.aspx', async () => {
  const calls = [];
  const res = (body, cookies = []) => new Response(body, { headers: cookies.map(c => ['set-cookie', c]) });
  const ctx = {
    sleep: async () => {},
    fetchResponse: async (url, opts = {}) => {
      calls.push({ url, opts });
      if (calls.length === 1) return res(SEARCH, ['ASP.NET_SessionId=s1; path=/; HttpOnly', 'TS01=a; Path=/']);
      if (calls.length === 2) return res("1|#||4|0|pageRedirect||window.open('JobDetails.aspx', '_blank');|", ['TS01=b; Path=/']);
      return res(JOB);
    },
  };
  const r = await tm.fetch({ url: URL1, title: 'AI Architect' }, ctx);
  assert.match(r.text, /^AI Architect/);
  assert.equal(calls[1].opts.method, 'POST');
  assert.equal(calls[1].opts.headers.cookie, 'ASP.NET_SessionId=s1; TS01=a');
  assert.equal(calls[2].url, 'https://careers.techmahindra.com/JobDetails.aspx');
  assert.equal(calls[2].opts.headers.cookie, 'ASP.NET_SessionId=s1; TS01=b');
  assert.ok(calls.every(c => c.opts.redirect === 'error'));
});
