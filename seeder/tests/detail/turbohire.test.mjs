import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import turbohire, { parseTurbohireJob, parseTurbohireUrl } from '../../sources/detail/turbohire.mjs';

const fx = JSON.parse(readFileSync(new URL('../fixtures/detail/turbohire-job.json', import.meta.url), 'utf8'));
const JOB = 'https://navi.turbohire.co/job/publicjobs/f40o9pddXkK0kQSb0Di0ZPVS4vtrFV%2Fv2EZQByZ0Rf_D1qhIUr57HxYzI1cN07jb';
const stub = (jobImpl) => {
  const calls = [];
  return { calls, sleep: async () => {}, fetchJson: async (url, opts) => {
    calls.push({ url, opts });
    return url.includes('/token/noauth') ? { access_token: 'tok123' } : jobImpl(url, opts);
  } };
};

test('url parsing keeps the percent-encoded id canonical; rejects non-job urls', () => {
  assert.equal(parseTurbohireUrl(JOB).id, 'f40o9pddXkK0kQSb0Di0ZPVS4vtrFV%2Fv2EZQByZ0Rf_D1qhIUr57HxYzI1cN07jb');
  assert.equal(parseTurbohireUrl(JOB).site, 'https://navi.turbohire.co');
  assert.equal(parseTurbohireUrl('https://api.turbohire.co/job/publicjobs/x'), null);
  assert.equal(parseTurbohireUrl('https://navi.turbohire.co/careerpage/abc'), null);
  assert.equal(turbohire.matches({ url: JOB }), true);
});

test('parse: JD + responsibilities + skills, recruiter email never included', () => {
  const r = parseTurbohireJob(fx);
  assert.equal(r.closed, false);
  assert.match(r.text, /^Head of Corporate Development\n\n### About the Team/);
  assert.match(r.text, /- Lead M&A\n- Own board decks/);
  assert.match(r.text, /Partner with the CFO\./);
  assert.match(r.text, /Skills: Corporate Development$/);
  assert.doesNotMatch(r.text, /@example\.com|<\w/);
});

test('parse: hiring-stage status ("Offered") is not closed; terminal status is; empty body -> null', () => {
  assert.equal(parseTurbohireJob({ ...fx, JobStatus: 'Offered' }).closed, false);
  assert.equal(parseTurbohireJob({ ...fx, JobStatus: 'Closed' }).closed, true);
  assert.equal(parseTurbohireJob({ ...fx, JobDescriptionV2: '', JobDescription: '', RolesAndResponsibilitiesV2: '' }), null);
});

test('fetch: token with tenant referer, then publicjobs?jobId with bearer', async () => {
  const ctx = stub(() => fx);
  const r = await turbohire.fetch({ url: JOB }, ctx);
  assert.ok(r.text.includes('Corporate Development'));
  assert.equal(ctx.calls[0].opts.headers.referer, 'https://navi.turbohire.co/');
  assert.equal(ctx.calls[1].url, 'https://api.turbohire.co/api/publicjobs?jobId=f40o9pddXkK0kQSb0Di0ZPVS4vtrFV%2Fv2EZQByZ0Rf_D1qhIUr57HxYzI1cN07jb&fieldVisibility=0');
  assert.equal(ctx.calls[1].opts.headers.authorization, 'Bearer tok123');
});

test('fetch: 404 -> closed', async () => {
  const ctx = stub(() => { throw Object.assign(new Error('HTTP 404'), { status: 404 }); });
  assert.deepEqual(await turbohire.fetch({ url: JOB }, ctx), { text: '', closed: true });
});
