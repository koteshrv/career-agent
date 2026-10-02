import test from 'node:test';
import assert from 'node:assert/strict';
import ripplehire, { parseRippleHirePage } from '../../sources/providers/ripplehire.mjs';

// One <jobVoList> job row, shaped like the live XML (most tags come back empty).
const row = (id, over = {}) => {
  const f = { jobTitle: `Engineer ${id}`, jobLocation: '', locations: 'Springfield', ...over };
  const tag = (name, value) => (value ? `<${name}>${value}</${name}>` : `<${name}/>`);
  return `<jobVoList><jobSeq>${id}</jobSeq>${tag('jobTitle', f.jobTitle)}<jobDesc/>${tag('jobLocation', f.jobLocation)}`
    + `<jobLocationList/><jobPostingDate/>${tag('locations', f.locations)}<jobId>${id}</jobId></jobVoList>`;
};
const page = (rows, total) => `<JobPageVO><startJobIndex>0</startJobIndex><totalJobCount>${total}</totalJobCount>`
  + `<jobVoList>${rows.join('')}</jobVoList></JobPageVO>`;
const rows = (from, n) => Array.from({ length: n }, (_, i) => row(from + i));

// Mock transport: records every call, replies from a queue, never waits.
function mockCtx(replies) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

const ENTRY = { name: 'Acme', careers_url: 'https://acme.ripplehire.com', ripplehire: { token: 'tok123' } };
const sentParams = (call) => JSON.parse(new URLSearchParams(call.opts.body).get('careerSiteUrlParams'));

test('location comes from <locations> when <jobLocation> is empty', () => {
  const { jobs, total, rows: n } = parseRippleHirePage(page([row(1, { locations: 'Springfield, Shelbyville' })], 1));
  assert.equal(total, 1);
  assert.equal(n, 1);
  assert.deepEqual(jobs, [{ id: '1', title: 'Engineer 1', location: 'Springfield, Shelbyville' }]);
});

test('city list and country are joined, duplicate segments collapsed, entities decoded', () => {
  const { jobs } = parseRippleHirePage(page([
    row(1, { locations: 'Springfield - Ohio - USA, Springfield - Ohio - USA', jobLocation: 'United States' }),
    row(2, { jobTitle: 'Program &amp; Project Lead ', locations: 'Pune', jobLocation: 'IND' }),
    row(3, { locations: '', jobLocation: 'IND' }),
    row(4, { locations: '', jobLocation: '' }),
    row(5, { locations: 'Select Location, Pune' }),
    row(6, { locations: 'Select Location' }),
  ], 6));
  assert.deepEqual(jobs.map((j) => j.location), ['Springfield - Ohio - USA, United States', 'Pune, IND', 'IND', '', 'Pune', '']);
  assert.equal(jobs[1].title, 'Program & Project Lead');
});

test('drops the CV drop-box pseudo-posting and rows without a title, but counts them as rows', () => {
  const parsed = parseRippleHirePage(page([
    row(1),
    row(2, { jobTitle: "Can't see the right job to apply to? Upload your CV here", locations: 'United Kingdom' }),
    row(3, { jobTitle: '' }),
  ], 3));
  assert.equal(parsed.rows, 3);
  assert.deepEqual(parsed.jobs.map((j) => j.id), ['1']);
});

test('empty board, JSON shape, and an unrecognised body', () => {
  assert.deepEqual(parseRippleHirePage(page([], 0)), { rows: 0, total: 0, jobs: [] });
  assert.deepEqual(parseRippleHirePage(''), { rows: 0, total: 0, jobs: [] });
  const json = JSON.stringify({ totalJobCount: 1, jobVoList: [{ jobSeq: 7, jobTitle: 'Analyst', locations: 'Pune', jobLocation: 'IND' }] });
  assert.deepEqual(parseRippleHirePage(json), { rows: 1, total: 1, jobs: [{ id: '7', title: 'Analyst', location: 'Pune, IND' }] });
  assert.throws(() => parseRippleHirePage('<html><body>Access denied</body></html>'), /unexpected response/);
  assert.throws(() => parseRippleHirePage('Service unavailable'), /unexpected response/);
});

test('fetch paginates to the total, POSTing the token with redirect:error every time', async () => {
  const ctx = mockCtx([page(rows(1, 10), 13), page(rows(11, 3), 13)]);
  const jobs = await ripplehire.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 13);
  assert.equal(ctx.calls.length, 2);
  for (const [i, c] of ctx.calls.entries()) {
    assert.equal(c.url, 'https://acme.ripplehire.com/candidate/candidatejobsearch');
    assert.equal(c.opts.method, 'POST');
    assert.equal(c.opts.redirect, 'error');
    assert.deepEqual(sentParams(c), { page: i, search: '*:*', token: 'tok123', source: 'CAREERSITE', pagesize: 100 });
  }
  assert.deepEqual(jobs[0], {
    title: 'Engineer 1',
    url: 'https://acme.ripplehire.com/candidate/?token=tok123&lang=en&source=CAREERSITE#detail/job/1',
    company: 'Acme',
    location: 'Springfield',
  });
});

test('a page made short by a dropped row does not end the pull', async () => {
  const first = rows(1, 9).concat(row(99, { jobTitle: 'Upload your CV here' }));
  const ctx = mockCtx([page(first, 15), page(rows(10, 5), 15)]);
  const jobs = await ripplehire.fetch(ENTRY, ctx);
  assert.equal(ctx.calls.length, 2);
  assert.equal(jobs.length, 14);
});

test('stops on an empty page when the total is missing; duplicates across pages collapse', async () => {
  const noTotal = (r) => `<JobPageVO><jobVoList>${r.join('')}</jobVoList></JobPageVO>`;
  const ctx = mockCtx([noTotal(rows(1, 10)), noTotal(rows(10, 2)), noTotal([])]);
  const jobs = await ripplehire.fetch(ENTRY, ctx);
  assert.equal(ctx.calls.length, 3);
  assert.equal(jobs.length, 11);
});

test('max_pages limits the pull; token falls back to the careers_url query', async () => {
  const ctx = mockCtx([page(rows(1, 10), 500), page(rows(11, 10), 500)]);
  const jobs = await ripplehire.fetch({
    name: 'Acme', careers_url: 'https://acme.ripplehire.com/candidate/?token=fromUrl&lang=en', max_pages: 1,
  }, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(sentParams(ctx.calls[0]).token, 'fromUrl');
  assert.ok(jobs[0].url.includes('token=fromUrl'));
});

test('host and token guards throw before any request', async () => {
  for (const careers_url of ['https://ripplehire.com.evil.example/x', 'http://acme.ripplehire.com', 'https://127.0.0.1/', 'nope']) {
    const ctx = mockCtx([]);
    await assert.rejects(ripplehire.fetch({ ...ENTRY, careers_url }, ctx), /ripplehire: (untrusted|invalid)/);
    assert.equal(ctx.calls.length, 0);
  }
  const ctx = mockCtx([]);
  await assert.rejects(ripplehire.fetch({ name: 'Acme', careers_url: 'https://acme.ripplehire.com' }, ctx), /missing 'token'/);
  assert.equal(ctx.calls.length, 0);
});

test('a transport failure rejects instead of returning a partial board', async () => {
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(ripplehire.fetch(ENTRY, mockCtx([page(rows(1, 10), 30), err])), /HTTP 404/);
});
