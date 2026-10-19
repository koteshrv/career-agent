import test from 'node:test';
import assert from 'node:assert/strict';
import workline, { resolveOrigin, parsePublishDate, parseWorklineResponse } from '../../sources/providers/workline.mjs';

const ENTRY = { name: 'Acme Finance', careers_url: 'https://app1397.workline.hr/careers' };
const ORIGIN = 'https://app1397.workline.hr';

// Shape of a real GetCurrentopening row (SBI Funds Management), trimmed to what matters.
const row = (n, over = {}) => ({
  Position_Name: ` Executive ${n} `,
  ExternalJobName: '',
  PublishDate: '07-Oct-2026',
  SearchKeyWord: `Executive-${n}-Job-in-Corporate-Office-308${n}`,
  TrackToken: `f6bf5312-07bb-40fb-86f5-90ae2ceeaff${n}`,
  LOCATIONNAME: 'Corporate Office',
  City_Name: 'Mumbai',
  State_Name: 'Maharashtra',
  Country_Name: 'India',
  Business_Name: 'Acme Finance Limited',
  ...over,
});
// The PageMethod double-encodes: obj1/obj2 are JSON *strings* inside the JSON.
const reply = (rows) => ({ d: { __type: 'x', obj1: JSON.stringify(rows), obj2: '[]' } });

function mockCtx(replies, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    ...extra,
  };
}

test('id and detect: only *.workline.hr is claimed', () => {
  assert.equal(workline.id, 'workline');
  assert.equal(workline.detect(ENTRY).url, `${ORIGIN}/CPortal/generalopening.aspx/GetCurrentopening`);
  for (const bad of [
    'http://app1397.workline.hr/careers',            // not https
    'https://app1397.workline.hr.evil.example/x',    // untrusted host
    'https://workline.hr.evil.example/x',
    'https://app1397.workline.hr:8443/careers',      // port
    'https://user:pw@app1397.workline.hr/careers',   // credentials
    'https://myltfs.ltfs.com/CPortal/GeneralOpening.aspx', // self-hosted: explicit provider only
    'not a url', null, undefined, 42,
  ]) assert.equal(workline.detect({ careers_url: bad }), null, String(bad));
  assert.equal(workline.detect(null), null);
  // detect() never claims a self-hosted host even when the entry names the provider; fetch() does accept it.
  assert.equal(workline.detect({ provider: 'workline', careers_url: 'https://myltfs.ltfs.com/CPortal/GeneralOpening.aspx' }), null);
  assert.equal(resolveOrigin({ provider: 'workline', careers_url: 'https://myltfs.ltfs.com/CPortal/GeneralOpening.aspx' }), 'https://myltfs.ltfs.com');
});

test('normalizes a posting: href as the page builds it, deduped location, UTC date', () => {
  const jobs = parseWorklineResponse(reply([row(1)]), 'Acme', ORIGIN);
  assert.deepEqual(jobs, [{
    title: 'Executive 1',
    url: `${ORIGIN}/CandidatePortal/f6bf5312-07bb-40fb-86f5-90ae2ceeaff1/Executive-1-Job-in-Corporate-Office-3081`,
    company: 'Acme',
    location: 'Corporate Office, Mumbai, Maharashtra, India',
    postedAt: Date.UTC(2026, 9, 7),
  }]);
});

test('title joins the external name; location parts are not repeated', () => {
  const [job] = parseWorklineResponse(reply([row(1, { ExternalJobName: 'Hiring Drive', LOCATIONNAME: 'Pune', City_Name: 'pune' })]), 'Acme', ORIGIN);
  assert.equal(job.title, 'Executive 1 - Hiring Drive');
  assert.equal(job.location, 'Pune, Maharashtra, India');
});

test('drops rows without title or URL parts and duplicates; a bad date degrades', () => {
  const jobs = parseWorklineResponse(reply([
    row(1, { Position_Name: ' ' }),
    row(2, { TrackToken: null }),
    row(3, { SearchKeyWord: '\uD800' }),
    null,
    row(4, { PublishDate: 'yesterday' }),
    row(4, { PublishDate: '07-Oct-2026' }), // same posting listed twice
    row(5, { SearchKeyWord: 'A b/c' }),
  ]), 'Acme', ORIGIN);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].postedAt, undefined);
  assert.ok(jobs[1].url.endsWith('/A%20b%2Fc')); // slug encoded like encodeURIComponent in the page
});

test('parsePublishDate', () => {
  assert.equal(parsePublishDate('31-Dec-2025'), Date.UTC(2025, 11, 31));
  assert.equal(parsePublishDate('1-jan-2026'), Date.UTC(2026, 0, 1));
  for (const bad of ['', null, undefined, '2026-10-07', '07-Foo-2026']) assert.equal(parsePublishDate(bad), undefined, String(bad));
});

test('empty board is [], an undocumented shape throws', () => {
  for (const empty of [null, {}, reply([]), { d: { obj1: '', obj2: '' } }, { d: { obj1: null } }]) {
    assert.deepEqual(parseWorklineResponse(empty, 'Acme', ORIGIN), []);
  }
  assert.throws(() => parseWorklineResponse({ message: 'nope' }, 'Acme', ORIGIN), /message/);
  assert.throws(() => parseWorklineResponse({ d: { obj1: '{broken' } }, 'Acme', ORIGIN), /not valid JSON/);
  assert.throws(() => parseWorklineResponse({ d: { obj1: '{"a":1}' } }, 'Acme', ORIGIN), /array/);
});

test('fetch: one POST with empty filters, redirect:error, same-origin Referer', async () => {
  const ctx = mockCtx([reply([row(1), row(2)])]);
  const jobs = await workline.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(ctx.calls.length, 1);
  const { url, opts } = ctx.calls[0];
  assert.equal(url, `${ORIGIN}/CPortal/generalopening.aspx/GetCurrentopening`);
  assert.equal(opts.method, 'POST');
  assert.equal(opts.redirect, 'error');
  assert.deepEqual(JSON.parse(opts.body), { JDFileName: '', OrgCode: '', KeyName: '' });
  assert.equal(opts.headers.referer, `${ORIGIN}/CPortal/GeneralOpening.aspx`);
});

test('fetch: a self-hosted portal works with an explicit provider; an unknown host throws before any request', async () => {
  const ctx = mockCtx([reply([row(1)])]);
  const jobs = await workline.fetch({ name: 'LTF', provider: 'workline', careers_url: 'https://myltfs.ltfs.com/CPortal/GeneralOpening.aspx' }, ctx);
  assert.ok(jobs[0].url.startsWith('https://myltfs.ltfs.com/CandidatePortal/'));

  const none = mockCtx([]);
  await assert.rejects(workline.fetch({ name: 'X', careers_url: 'https://evil.example/CPortal/GeneralOpening.aspx' }, none), /careers_url/);
  assert.equal(none.calls.length, 0);
});

test('probe: one request under ctx.maxPages 1; a rejection propagates unwrapped', async () => {
  const ctx = mockCtx([reply([row(1)])], { maxPages: 1 });
  await workline.fetch(ENTRY, ctx);
  assert.equal(ctx.calls.length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400;
  await assert.rejects(workline.fetch(ENTRY, mockCtx([boom], { maxPages: 1 })), e => e === boom);
});
