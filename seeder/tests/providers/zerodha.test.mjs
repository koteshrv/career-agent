import test from 'node:test';
import assert from 'node:assert/strict';
import zerodha, { parseZerodhaResponse } from '../../sources/providers/zerodha.mjs';

test('explicit-only detect', () => {
  assert.equal(zerodha.id, 'zerodha');
  assert.ok(zerodha.detect({ provider: 'zerodha' })?.url);
  assert.equal(zerodha.detect({ careers_url: 'https://careers.zerodha.com/' }), null);
});

test('normalizes rows, defaults null location, dedups by name, keeps the description', () => {
  const jobs = parseZerodhaResponse({ success: true, data: [
    { job_title: 'Video Editor', name: 'video-editor', location: null, description: '<p>Edit videos.</p>' },
    { job_title: 'Dup', name: 'video-editor', location: null },
    { job_title: 'Dev', name: 'dev', location: 'Mumbai' },
    { job_title: '', name: 'x' },
  ] }, 'Zerodha');
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], { title: 'Video Editor', url: 'https://careers.zerodha.com/?job=video-editor',
    company: 'Zerodha', location: 'Bengaluru, India', description: 'Edit videos.' });
  assert.deepEqual(jobs[1], { title: 'Dev', url: 'https://careers.zerodha.com/?job=dev', company: 'Zerodha', location: 'Mumbai' });
});

test('empty and malformed payloads', () => {
  assert.deepEqual(parseZerodhaResponse({ success: true, data: [] }, 'Z'), []);
  assert.throws(() => parseZerodhaResponse(null, 'Z'));
  assert.throws(() => parseZerodhaResponse({ nope: 1 }, 'Z'));
});
