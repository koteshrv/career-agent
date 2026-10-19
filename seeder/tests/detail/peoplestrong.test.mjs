import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ps, { parsePeopleStrongJob } from '../../sources/detail/peoplestrong.mjs';
import { loadDetailers, findDetailer } from '../../sources/detail/_registry.mjs';

const fx = JSON.parse(readFileSync(new URL('../fixtures/detail/peoplestrong-job.json', import.meta.url), 'utf8'));
const URL1 = 'https://bflcareers.peoplestrong.com/job/detail/JR00239436';
const stub = (impl) => { const calls = []; return { calls, sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); return impl(url, opts); } }; };

test('matches only <tenant>.peoplestrong.com/job/detail/<code>', () => {
  assert.ok(ps.matches({ url: URL1 }));
  assert.ok(ps.matches({ url: 'https://careers-bmwtechworks.peoplestrong.com/job/detail/BMW123' }));
  assert.ok(!ps.matches({ url: 'https://bflcareers.peoplestrong.com/home' }));
  assert.ok(!ps.matches({ url: 'https://www.peoplestrong.com/job/detail/X1' }));
  assert.ok(!ps.matches({ url: 'https://evilpeoplestrong.com/job/detail/X1' }));
  assert.ok(!ps.matches({ url: 'http://bflcareers.peoplestrong.com/job/detail/X1' }));
  assert.ok(!ps.matches({ url: 'not a url' }));
});

test('registry routes peoplestrong job urls to this detailer', async () => {
  const d = await loadDetailers();
  assert.ok(d.has('peoplestrong'));
  assert.deepEqual(d.get('peoplestrong').hosts, ['peoplestrong.com']);
  assert.equal(findDetailer(d, { url: URL1 }).id, 'peoplestrong');
});

test('parse: title + stripped JD, no markup', () => {
  const r = parsePeopleStrongJob(fx);
  assert.equal(r.closed, undefined);
  assert.match(r.text, /^Unit Manager - AI Unit\n\nJob Purpose\nThis role supports/);
  assert.match(r.text, /Required Qualifications and Experience/);
  assert.doesNotMatch(r.text, /<|&nbsp;|&amp;|style=/);
});

test('parse: unknown code -> closed; non-OPEN status -> closed; no JD -> final empty (the page renders the same record)', () => {
  const stubOnly = { response: { minSalary: '0', maxSalary: '0', Username: null }, messageCode: { code: 200 } };
  assert.deepEqual(parsePeopleStrongJob(stubOnly), { text: '', closed: true });
  assert.deepEqual(parsePeopleStrongJob({ response: { ...fx.response, requisitionStatus: 'CLOSED' } }), { text: '', closed: true });
  assert.deepEqual(parsePeopleStrongJob({ response: { ...fx.response, jobDescription: '' } }), { text: '', final: true });
  assert.equal(parsePeopleStrongJob({ response: null, messageCode: { code: 201 } }), null);
  assert.equal(parsePeopleStrongJob(null), null);
});

test('fetch: GETs the tenant job/v2 endpoint the page calls', async () => {
  const ctx = stub(() => fx);
  const r = await ps.fetch({ url: URL1 }, ctx);
  assert.ok(r.text.length > 500);
  const { url, opts } = ctx.calls[0];
  assert.equal(url, 'https://bflcareers.peoplestrong.com/api/cp/rest/altone/cp/job/JR00239436/v2?part=basic,organisational,descriprion,workflow,skill,qualification,certification,language,applied&isReqId=false');
  assert.equal(opts.method, undefined);
  assert.equal(opts.redirect, 'error');
  assert.equal(opts.headers.referer, URL1);
});

test('fetch: slash job codes (stored %2F-encoded or as the portal links them) map to the API form', async () => {
  for (const u of ['https://larsentoubrocareers.peoplestrong.com/job/detail/LNT%2FSE-E%2F1893593',
                   'https://larsentoubrocareers.peoplestrong.com/job/detail/LNT_SE-E_1893593']) {
    const ctx = stub(() => fx);
    await ps.fetch({ url: u }, ctx);
    assert.match(ctx.calls[0].url, /\/cp\/job\/LNT_SE-E_1893593\/v2\?/);
  }
  assert.ok(!ps.matches({ url: 'https://x.peoplestrong.com/job/detail/%E0%A4%A' }));  // malformed escape
});

test('fetch: HTTP errors propagate (fetch-detail treats them as none)', async () => {
  const boom = stub(() => { throw Object.assign(new Error('HTTP 500'), { status: 500 }); });
  await assert.rejects(ps.fetch({ url: URL1 }, boom), /500/);
});
