import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import darwinbox, { parseJobUrl, darwinboxItemText } from '../../sources/detail/darwinbox.mjs';

const fx = JSON.parse(readFileSync(new URL('../fixtures/detail/darwinbox-alljobs.json', import.meta.url), 'utf8'));
const JOB = 'https://dbx.darwinbox.in/ms/candidatev2/main/careers/jobDetails/a6a756fef6f7dc';

function stub(listImpl) {
  const calls = [];
  return {
    calls, transport: 'http', sleep: async () => {},
    fetchResponse: async (url) => new Response('<html></html>', { status: 200, headers: [['set-cookie', '__cf_bm=zzz; Path=/; HttpOnly']] }),
    fetchJson: async (url, opts) => { calls.push({ url, opts }); return listImpl(JSON.parse(opts.body)); },
  };
}

test('url parsing: tenant origin, company id, job id', () => {
  assert.deepEqual(parseJobUrl(JOB), { origin: 'https://dbx.darwinbox.in', companyId: 'main', id: 'a6a756fef6f7dc' });
  assert.equal(parseJobUrl('https://dbx.darwinbox.in/ms/candidatev2/main/careers/allJobs'), null);
  assert.equal(parseJobUrl('https://evil.example.com/ms/candidatev2/main/careers/jobDetails/x'), null);
  assert.equal(darwinbox.matches({ url: JOB }), true);
});

test('item text: title, facts, escaped JD decoded to text, no recruiter data', () => {
  const t = darwinboxItemText(fx.data[0]);
  assert.match(t, /^Payroll SME \(Implementation\)\n\nImplementation \| Full-time \| Experience: 5 - 8 Years \| Location: Bengaluru, Karnataka, India/);
  assert.match(t, /Own payroll go-lives & migrations\./);
  assert.match(t, /- Configure statutory rules\n- Train customers/);
  assert.doesNotMatch(t, /<|&lt;|@example/);
});

test('item text: empty JD gives the bare title only; a placeholder JD is returned as-is for the quality gate', () => {
  assert.equal(darwinboxItemText({ ...fx.data[0], jd: '', jd_summary: '' }), 'Payroll SME (Implementation)');
  assert.match(darwinboxItemText({ ...fx.data[0], jd: '&lt;p&gt;Please enter job description&lt;/p&gt;' }), /Please enter job description/);
});

test('fetch: primes cookie, POSTs alljobs with id filter, returns the matching item', async () => {
  const ctx = stub(() => fx);
  const r = await darwinbox.fetch({ url: JOB }, ctx);
  assert.equal(r.closed, false);
  assert.equal(r.final, true);
  assert.match(r.text, /Payroll SME/);
  const bare = stub(() => ({ ...fx, data: fx.data.map(x => ({ ...x, jd: '', jd_summary: '' })) }));
  assert.match((await darwinbox.fetch({ url: JOB }, bare)).text, /^Payroll SME/);  // title-only, final: no Playwright for "No job description at the moment!"
  const { url, opts } = ctx.calls[0];
  assert.equal(url, 'https://dbx.darwinbox.in/ms/candidateapi/job/alljobs?companyId=main');
  assert.equal(opts.headers.cookie, '__cf_bm=zzz');
  assert.equal(opts.redirect, 'error');
  assert.equal(JSON.parse(opts.body).id, 'a6a756fef6f7dc');
});

test('fetch: id filter returns nothing -> closed; a 403 (Cloudflare) propagates for the caller to record', async () => {
  const gone = stub(() => ({ status: 'success', data: [], job_counts: 0 }));
  assert.deepEqual(await darwinbox.fetch({ url: JOB }, gone), { text: '', closed: true });
  const blocked = stub(() => { throw Object.assign(new Error('HTTP 403 Forbidden'), { status: 403 }); });
  await assert.rejects(darwinbox.fetch({ url: JOB }, blocked), e => e.status === 403);
});

test('fetch: tenant ignoring the id filter is paged until the id is found', async () => {
  const other = n => Array.from({ length: n }, (_, i) => ({ id: `x${i}`, title: 't', jd: 'z' }));
  const ctx = stub(({ page }) => page === 1
    ? { data: other(2), job_counts: 3 }
    : { data: [{ ...fx.data[0] }], job_counts: 3 });
  const r = await darwinbox.fetch({ url: JOB }, ctx);
  assert.equal(ctx.calls.length, 2);
  assert.match(r.text, /Payroll SME/);
});
