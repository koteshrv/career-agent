import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import spire, { parseSpireJob, parseSpireUrl } from '../../sources/detail/spire2grow.mjs';

const fx = JSON.parse(readFileSync(new URL('../fixtures/detail/spire2grow-job.json', import.meta.url), 'utf8'));
const JOB = 'https://jobs.myntra.com/jobs/4524734408';
const stub = (jobImpl) => {
  const calls = [];
  return { calls, sleep: async () => {},
    fetchText: async (url, opts) => { calls.push({ url, opts }); return 'MYNTRA-93as3\n'; },
    fetchJson: async (url, opts) => { calls.push({ url, opts }); return jobImpl(); } };
};

test('url parsing and matching (known host, or ats_provider for other tenants)', () => {
  assert.deepEqual(parseSpireUrl(JOB), { host: 'jobs.myntra.com', id: '4524734408' });
  assert.equal(parseSpireUrl('https://jobs.myntra.com/jobs'), null);
  assert.equal(spire.matches({ url: JOB }), true);
  assert.equal(spire.matches({ url: 'https://careers.other.com/jobs/1', ats_provider: 'spire2grow' }), true);
  assert.equal(spire.matches({ url: 'https://careers.other.com/jobs/1', ats_provider: 'lever' }), false);
});

test('parse: title, facts, JD list structure, skills; no recruiter data or boilerplate', () => {
  const r = parseSpireJob(fx);
  assert.equal(r.closed, false);
  assert.match(r.text, /^Technical Lead-Backend Engineering\n\nfull time \| hybrid \| Experience: 5-7 years \| Location: /);
  assert.match(r.text, /guide a team & own design\./);
  assert.match(r.text, /- Build services\n- Mentor engineers/);
  assert.match(r.text, /Skills: java, spring boot$/);
  assert.doesNotMatch(r.text, /@example|Who are we|<\w/);
});

test('parse: terminal status closed, open not; no JD -> null', () => {
  assert.equal(parseSpireJob({ ...fx, jobStatus: { statusCode: 'CLOSED' } }).closed, true);
  assert.equal(parseSpireJob({ ...fx, jobDescription: '' }), null);
});

test('fetch: resolves workspace id then GETs displayId with the workspaceid header', async () => {
  const ctx = stub(() => fx);
  const r = await spire.fetch({ url: JOB }, ctx);
  assert.ok(r.text.includes('Technical Lead'));
  assert.equal(ctx.calls[0].url, 'https://io.spire2grow.com/ies/v1/p/workspaceId?domain=jobs.myntra.com');
  assert.equal(ctx.calls[1].url, 'https://io.spire2grow.com/ies/v1/p/requisition/displayId/4524734408');
  assert.equal(ctx.calls[1].opts.headers.workspaceid, 'MYNTRA-93as3');
});

test('fetch: 404 -> closed', async () => {
  const ctx = stub(() => { throw Object.assign(new Error('HTTP 404'), { status: 404 }); });
  assert.deepEqual(await spire.fetch({ url: JOB }, ctx), { text: '', closed: true });
});
