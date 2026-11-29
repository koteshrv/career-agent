import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import tcs, { parseTcsPayload, parseTcsUrl } from '../../sources/detail/tcs.mjs';

const fx = JSON.parse(readFileSync(new URL('../fixtures/detail/tcs-job.json', import.meta.url), 'utf8'));
const URL1 = 'https://ibegin.tcsapps.com/candidate/next/en-IN/jobs/434101J';

const csrf = () => new Response('{}', { status: 401, headers: [['set-cookie', 'XSRF-TOKEN=abc; Path=/'], ['set-cookie', 'sid=1; HttpOnly'], ['X-NEXT-XSRF-TOKEN', 'tok-1']] });
const stub = (impl) => { const calls = []; return { calls, sleep: async () => {}, rawFetch: async () => csrf(), fetchJson: async (url, opts) => { calls.push({ url, opts }); return impl(url, opts); } }; };

test('url parsing: J regular, W walk-in, others rejected', () => {
  assert.deepEqual(parseTcsUrl(URL1), { locale: 'en-IN', id: '434101', kind: 'J' });
  assert.equal(parseTcsUrl('https://ibegin.tcsapps.com/candidate/next/en-IN/jobs/12W').kind, 'W');
  assert.equal(parseTcsUrl('https://ibegin.tcsapps.com/candidate/next/en-IN/jobs/search'), null);
  assert.equal(tcs.matches({ url: URL1 }), true);
});

test('parse: title, facts line and stripped description', () => {
  const r = parseTcsPayload(fx, '434101', Date.parse('2026-10-09'));
  assert.equal(r.closed, false);
  assert.match(r.text, /^Tower Lead\n\nLocation: Chennai \| Experience: 10 - 15 Years/);
  assert.match(r.text, /Proficiency in core accounting, IFRS & GAAP\./);
  assert.doesNotMatch(r.text, /<|\r/);
});

test('parse: API answering with another job id means not found (closed)', () => {
  assert.deepEqual(parseTcsPayload(fx, '9999999'), { text: '', closed: true });
  assert.deepEqual(parseTcsPayload({ result: false }, '1'), { text: '', closed: true });
});

test('parse: past applyby -> closed, empty description -> bare title only, final (no browser render)', () => {
  const old = { payload: { ...fx.payload, applyby: '2017-02-28 00:00:00' } };
  assert.equal(parseTcsPayload(old, '434101', Date.parse('2026-10-09')).closed, true);
  const empty = { payload: { ...fx.payload, description: '' } };
  assert.deepEqual(parseTcsPayload(empty, '434101', Date.parse('2026-10-09')), { text: 'Tower Lead', final: true, closed: false });
});

test('fetch: csrf token + cookies are sent, id has the J suffix stripped', async () => {
  const ctx = stub(() => fx);
  const r = await tcs.fetch({ url: URL1 }, ctx);
  assert.ok(r.text.includes('Tower Lead'));
  const { url, opts } = ctx.calls[0];
  assert.equal(url, 'https://ibegin.tcsapps.com/candidate/next/api/en-IN/job/desc/434101');
  assert.equal(opts.headers['next-xsrf-token'], 'tok-1');
  assert.equal(opts.headers.cookie, 'XSRF-TOKEN=abc; sid=1');
  assert.equal(opts.redirect, 'error');
});

test('fetch: walk-in ids use the walkin endpoint; missing token throws', async () => {
  const ctx = stub(() => fx);
  await tcs.fetch({ url: 'https://ibegin.tcsapps.com/candidate/next/en-IN/jobs/434101W' }, ctx);
  assert.match(ctx.calls[0].url, /\/job\/desc\/walkin\/434101$/);
  const noTok = { ...ctx, rawFetch: async () => new Response('{}', { status: 401 }) };
  await assert.rejects(tcs.fetch({ url: URL1 }, noTok), /XSRF/);
});
