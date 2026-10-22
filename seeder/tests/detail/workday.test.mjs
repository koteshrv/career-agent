import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import workday, { parseWorkdayUrl, parseWorkdayJob } from '../../sources/detail/workday.mjs';

const fx = JSON.parse(readFileSync(new URL('../fixtures/detail/workday-job.json', import.meta.url), 'utf8'));
const H = 'https://nvidia.wd5.myworkdayjobs.com';
const API = `${H}/wday/cxs/nvidia/NVIDIAExternalCareerSite/job/India-Bengaluru/Senior-Technical-Support-Engineer--Networking_JR2027104`;

test('url -> CXS mapping: plain, locale-prefixed, /apply, query, missing site', () => {
  const tail = '/job/India-Bengaluru/Senior-Technical-Support-Engineer--Networking_JR2027104';
  for (const u of [`${H}/NVIDIAExternalCareerSite${tail}`, `${H}/en-US/NVIDIAExternalCareerSite${tail}`,
    `${H}/en-US/NVIDIAExternalCareerSite${tail}/apply?source=x#y`, `${H}/en${tail.replace('/job', '/NVIDIAExternalCareerSite/job')}`,
    `${H}${tail}`, `${H}/en-US${tail}`]) assert.equal(parseWorkdayUrl(u)?.api, API, u);
  assert.equal(parseWorkdayUrl('https://wd.myworkdayjobs.com/x/job/a/b')?.tenant, undefined);
  assert.equal(parseWorkdayUrl(`${H}/NVIDIAExternalCareerSite`), null);
  assert.equal(parseWorkdayUrl('https://example.com/x/job/a/b'), null);
  assert.equal(workday.matches({ url: `${H}/NVIDIAExternalCareerSite/job/a/b_1` }), true);
});

test('parse: text structure, all locations, metadata', () => {
  const r = parseWorkdayJob(fx);
  assert.equal(r.closed, false);
  assert.deepEqual(r.locations, ['India, Bengaluru', 'India, Mumbai', 'India, Gurugram', 'India, Remote', 'India, Hyderabad', 'India, Pune']);
  assert.match(r.text, /^Senior Technical Support Engineer, Networking\n\nLocation: India, Bengaluru; India, Mumbai/);
  assert.match(r.text, /Country: India\nTime type: Full time\nJob requisition ID: JR2027104\nPosted: 2026-10-05/);
  assert.doesNotMatch(r.text, /<\w/);
  assert.equal(r.canApply, true);
});

test('parse: no body or no posting -> null; posted:false -> closed', () => {
  assert.equal(parseWorkdayJob({}), null);
  assert.equal(parseWorkdayJob({ jobPostingInfo: { title: 't', jobDescription: '' } }), null);
  assert.equal(parseWorkdayJob({ jobPostingInfo: { ...fx.jobPostingInfo, posted: false } }).closed, true);
});

test('fetch: GETs the CXS url; 404/410 = closed; other errors and non-JSON throw', async () => {
  const job = { url: `${H}/en-US/NVIDIAExternalCareerSite/job/India-Bengaluru/Senior-Technical-Support-Engineer--Networking_JR2027104` };
  const calls = [];
  const ok = await workday.fetch(job, { sleep: async () => {}, fetchJson: async u => { calls.push(u); return fx; } });
  assert.deepEqual(calls, [API]);
  assert.equal(ok.locations.length, 6);
  for (const status of [404, 410]) {
    const r = await workday.fetch(job, { sleep: async () => {}, fetchJson: async () => { throw Object.assign(new Error('x'), { status }); } });
    assert.deepEqual(r, { text: '', closed: true, final: true });
  }
  await assert.rejects(workday.fetch(job, { sleep: async () => {}, fetchJson: async () => { throw new SyntaxError('Unexpected token <'); } }));
});
