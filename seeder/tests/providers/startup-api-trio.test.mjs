import test from 'node:test';
import assert from 'node:assert/strict';
import zerodha, { parseZerodhaResponse } from '../../sources/providers/zerodha.mjs';
import m2p, { parseM2pResponse } from '../../sources/providers/m2pfintech.mjs';
import sfx, { parseShadowfaxResponse } from '../../sources/providers/shadowfax.mjs';

test('zerodha', () => {
  assert.ok(zerodha.detect({ provider: 'zerodha' }));
  assert.equal(zerodha.detect({}), null);
  const j = parseZerodhaResponse({ success: true, count: 1, data: [{ name: 'video-editor', job_title: 'Video Editor', location: null, description: '<p>Edit <b>videos</b></p>' }] }, 'Zerodha');
  assert.deepEqual(j, [{ title: 'Video Editor', url: 'https://careers.zerodha.com/?job=video-editor', company: 'Zerodha', location: 'Bengaluru, India', description: 'Edit videos' }]);
  assert.throws(() => parseZerodhaResponse({ success: false }, 'Z'));
});

test('m2pfintech', () => {
  const row = { job_id: 'abc', job_title: 'Analyst', location: ['Chennai, Tamil Nadu, India (CHE)'], job_created_timestamp: '22-10-2026 17:17:59', is_remote: 0, post_on_careers_page: 1 };
  const [j] = parseM2pResponse({ status: 1, data: [row, { ...row, job_id: 'x', post_on_careers_page: 0 }] }, 'M2P');
  assert.equal(j.url, 'https://careers.m2pfintech.com/job-description/abc');
  assert.equal(j.location, 'Chennai, Tamil Nadu, India');
  assert.equal(j.postedAt, Date.UTC(2026, 9, 22, 11, 47, 59));
  assert.throws(() => parseM2pResponse({ status: 0, message: 'IP not allowed' }, 'M2P'), /IP not allowed/);
});

test('m2pfintech retries IP-not-allowed', async () => {
  const replies = [{ status: 0, message: 'IP not allowed' }, { status: 1, data: [{ job_id: 'a', job_title: 'T', location_city: ['Pune'] }] }];
  const ctx = { sleep: async () => {}, fetchJson: async () => replies.shift() };
  const jobs = await m2p.fetch({ name: 'M2P' }, ctx);
  assert.equal(jobs.length, 1);
});

test('shadowfax', () => {
  assert.deepEqual(parseShadowfaxResponse({ totalRecords: 0, response: null }, 'S'), []);
  const [j] = parseShadowfaxResponse({ response: [{ jobTitle: 'Rider Lead', locationHierarchy: 'India>Karnataka>Bengaluru', jobDetailUrl: 'https://x.test/j/1' }] }, 'S');
  assert.equal(j.location, 'Bengaluru');
  assert.equal(j.url, 'https://x.test/j/1');
  assert.throws(() => parseShadowfaxResponse(null, 'S'));
  assert.ok(sfx.detect({ provider: 'shadowfax' }));
});
