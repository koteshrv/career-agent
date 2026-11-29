import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import zwayam, { parseZwayamJob } from '../../sources/detail/zwayam.mjs';

const fx = JSON.parse(readFileSync(new URL('../fixtures/detail/zwayam-job.json', import.meta.url), 'utf8'));
const URL1 = 'https://careers.persistent.com/jobview/dev-lead-india-pune-2026090312450292';
const URL2 = 'https://careers.coforge.com/coforge/jobview/scrum-lead-madrid-2026091100500580';
const stub = (impl) => { const calls = []; return { calls, sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); return impl(url, opts); } }; };

test('matches only zwayam jobview urls', () => {
  assert.equal(zwayam.matches({ url: URL1, ats_provider: 'zwayam' }), true);
  assert.equal(zwayam.matches({ url: URL2, ats_provider: 'zwayam' }), true);
  assert.equal(zwayam.matches({ url: 'https://careers.persistent.com/', ats_provider: 'zwayam' }), false);
  assert.equal(zwayam.matches({ url: URL1, ats_provider: 'lever' }), false);
});

test('matches a tenant jobview url stored without a provider (or as generic)', () => {
  assert.equal(zwayam.matches({ url: URL1 }), true);
  assert.equal(zwayam.matches({ url: URL1, ats_provider: 'generic' }), true);
  assert.equal(zwayam.matches({ url: 'https://careers.persistent.com/careers' }), false);
  assert.equal(zwayam.matches({ url: 'https://example.com/jobview/x-2026' }), false);
  assert.ok(zwayam.hosts.includes('careers.rsystems.com'));  // from providers.json zwayam_domain
});

test('parse: title + stripped JD with list structure, no markup', () => {
  const r = parseZwayamJob(fx);
  assert.equal(r.closed, false);
  assert.match(r.text, /^Oracle Fusion Finance Functional Consultant\n\nAbout Position:/);
  assert.match(r.text, /- Configure GL, AP, AR\n- Run UAT/);
  assert.match(r.text, /analyst\./);
  assert.match(r.text, /Expertise You'll Bring/);
  assert.doesNotMatch(r.text, /<|&nbsp;|&amp;/);
});

test('parse: no body -> null (nothing invented), non-1 status -> closed', () => {
  assert.equal(parseZwayamJob({ ...fx, longDescription: '', jobConfigurationData: null }), null);
  assert.equal(parseZwayamJob({ ...fx, status: 0 }).closed, true);
  assert.equal(parseZwayamJob(null), null);
});

test('fetch: POSTs the slug to the jobs-service endpoint with tenant origin', async () => {
  const ctx = stub(() => fx);
  const r = await zwayam.fetch({ url: URL2, ats_provider: 'zwayam' }, ctx);
  assert.ok(r.text.length > 50);
  const { url, opts } = ctx.calls[0];
  assert.equal(url, 'https://public.zwayam.com/jobs-service/v1/jobs/careersite');
  assert.equal(opts.method, 'POST');
  assert.equal(opts.redirect, 'error');
  assert.equal(opts.headers.origin, 'https://careers.coforge.com');
  assert.deepEqual(JSON.parse(opts.body), { jobUrl: 'scrum-lead-madrid-2026091100500580', externalSource: 'CAREERSITE', campusUrl: 'empty', companyId: '15173' });  // Coforge's providers.json company_id, decoded
  const unknown = stub(() => fx);
  await zwayam.fetch({ url: 'https://careers.unlisted.example/jobview/x-2026', ats_provider: 'zwayam' }, unknown);
  assert.equal(JSON.parse(unknown.calls[0].opts.body).companyId, '');  // not in providers.json: the API still resolves the slug
});

test('fetch: companyId is the tenant\'s numeric id from providers.json (ITC Infotech answers 404 without it)', async () => {
  const ctx = stub(() => fx);
  await zwayam.fetch({ url: 'https://jobs.itcinfotech.com/itcinfotech/jobview/consultant-bangalore-2026093013155491' }, ctx);
  assert.equal(JSON.parse(ctx.calls[0].opts.body).companyId, '15154');  // base64 MTUxNTQ= in providers.json
  assert.equal(ctx.calls[0].opts.headers.origin, 'https://jobs.itcinfotech.com');
});

test('fetch: 404 ("no longer accepting applications") -> closed; 500 propagates', async () => {
  const gone = stub(() => { throw Object.assign(new Error('HTTP 404'), { status: 404 }); });
  assert.deepEqual(await zwayam.fetch({ url: URL1 }, gone), { text: '', closed: true });
  const boom = stub(() => { throw Object.assign(new Error('HTTP 400'), { status: 400 }); });
  await assert.rejects(zwayam.fetch({ url: URL1 }, boom), /400/);
});
