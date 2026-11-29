import test from 'node:test';
import assert from 'node:assert/strict';
import zoho, { parseZohoRecruitPage, resolveBoardUrl } from '../../sources/providers/zohorecruit.mjs';

const BOARD = 'https://acme.zohorecruit.com/jobs/Careers';

const row = (id, over = {}) => ({
  Posting_Title: `Engineer ${id}`,
  Job_Opening_Name: `internal-${id}`,
  City: 'Springfield',
  State: 'Oregon',
  Country: 'USA',
  Remote_Job: false,
  Publish: true,
  Date_Opened: '2026-01-02',
  Job_Description: 'Build things for ExampleCo customers and keep them running smoothly without ...',
  id: String(id),
  ...over,
});

// The page escapes the JSON the way the real one does: &#34; for quotes.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&#34;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const page = (rows) => `<html><head><title>Acme Careers</title></head><body>
<input type="hidden" value="${esc(JSON.stringify({ page_name: 'Careers' }))}" id="meta">
<input type="hidden" value="${esc(JSON.stringify(rows))}" id="jobs">
</body></html>`;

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

test('id and URL-pattern detect: zohorecruit hosts only', () => {
  assert.equal(zoho.id, 'zohorecruit');
  assert.deepEqual(zoho.detect({ careers_url: BOARD }), { url: BOARD });
  assert.equal(zoho.detect({ careers_url: 'https://acme.zohorecruit.in/jobs/Hiring/123/Some-Job?source=CareerSite' }).url, 'https://acme.zohorecruit.in/jobs/Hiring');
  assert.equal(zoho.detect({ careers_url: 'https://ACME.zohorecruit.eu/' }).url, 'https://acme.zohorecruit.eu/jobs/Careers');

  for (const careers_url of [
    'https://careers.example.com/jobs/Careers', // branded: explicit provider only
    'https://zohorecruit.com.evil.example/jobs/Careers',
    'https://zohorecruit.com/jobs/Careers',
    'http://acme.zohorecruit.com/jobs/Careers',
    'https://acme.zohorecruit.com:8443/jobs/Careers',
    'not a url', '', null, 42, undefined,
  ]) assert.equal(zoho.detect({ careers_url }), null, String(careers_url));
  assert.equal(zoho.detect(null), null);
});

test('a branded host resolves only with allowBranded, and never an internal one', () => {
  const branded = { careers_url: 'https://careers.example.com/jobs/Careers' };
  assert.equal(resolveBoardUrl(branded, false), null);
  assert.equal(resolveBoardUrl(branded, true), 'https://careers.example.com/jobs/Careers');
  for (const careers_url of ['https://127.0.0.1/jobs/Careers', 'https://[::1]/jobs/Careers', 'https://localhost/jobs/Careers', 'https://intranet/jobs/Careers', 'https://hr.corp.internal/jobs/Careers', 'https://user:pw@careers.example.com/jobs/Careers']) {
    assert.equal(resolveBoardUrl({ careers_url }, true), null, careers_url);
  }
});

test('normalizes rows: decoded title, joined location, id URL, date; teaser is not a description', () => {
  const jobs = parseZohoRecruitPage(page([row(101, { Posting_Title: 'R&D "Lead" <Platform>' })]), BOARD, 'Acme');
  assert.deepEqual(jobs, [{
    title: 'R&D "Lead" <Platform>',
    url: `${BOARD}/101`,
    company: 'Acme',
    location: 'Springfield, Oregon, USA',
    postedAt: Date.parse('2026-01-02'),
  }]);
});

test('tenant field variants: Country1, remote, missing fields, full description', () => {
  const jobs = parseZohoRecruitPage(page([
    { Posting_Title: 'Sales', Country1: 'India', id: '1', Publish: true },
    row(2, { City: null, State: null, Country: null, Remote_Job: true }),
    row(3, { City: 'Tamil Nadu', State: 'Tamil Nadu', Country: 'India', Remote_Job: true }),
    row(4, { Job_Description: '<p>Full text of the role.</p>' }),
  ]), BOARD, 'Acme');
  assert.deepEqual(jobs.map(j => j.location), ['India', 'Remote', 'Tamil Nadu, India (Remote)', 'Springfield, Oregon, USA']);
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal(jobs[2].description, undefined);
  assert.equal(jobs[3].description, 'Full text of the role.');
});

test('drops unpublished rows and rows without a title or usable id; bad date is omitted', () => {
  const jobs = parseZohoRecruitPage(page([
    row(1, { Publish: false }),
    row(2, { Posting_Title: '  ', Job_Opening_Name: '' }),
    row(3, { id: null }),
    row('\uD800'),
    null,
    row(5, { Date_Opened: 'not a date' }),
  ]), BOARD, 'Acme');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, `${BOARD}/5`);
  assert.equal(jobs[0].postedAt, undefined);
});

test('empty list is an empty board; a page without the jobs input throws', () => {
  assert.deepEqual(parseZohoRecruitPage(page([]), BOARD, 'Acme'), []);
  assert.deepEqual(parseZohoRecruitPage('', BOARD, 'Acme'), []);
  assert.deepEqual(parseZohoRecruitPage(null, BOARD, 'Acme'), []);
  assert.throws(() => parseZohoRecruitPage('<html><title>Page does not exist</title></html>', BOARD, 'Acme'), /Page does not exist/);
  assert.throws(() => parseZohoRecruitPage(page({ jobs: 1 }), BOARD, 'Acme'), /expected an array/);
  assert.throws(() => parseZohoRecruitPage('<input type="hidden" value="[{oops" id="jobs">', BOARD, 'Acme'), /did not parse/);
});

test('fetch makes one request to the rebuilt board URL with redirect:error', async () => {
  const ctx = mockCtx([page([row(1), row(2)])]);
  const jobs = await zoho.fetch({ name: 'Acme', careers_url: `${BOARD}/999/Some-Job?source=CareerSite` }, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, BOARD);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('branded domain: fetched with an explicit provider, refused without one', async () => {
  const careers_url = 'https://careers.example.com/jobs/Hiring';
  const ctx = mockCtx([page([row(7)])]);
  const jobs = await zoho.fetch({ name: 'ExampleCo', provider: 'zohorecruit', careers_url }, ctx);
  assert.equal(jobs[0].url, 'https://careers.example.com/jobs/Hiring/7');

  const refused = mockCtx([page([row(7)])]);
  await assert.rejects(zoho.fetch({ name: 'ExampleCo', careers_url }, refused), /untrusted or invalid/);
  assert.equal(refused.calls.length, 0);
});

test('the host guard throws before any request, even with an explicit provider', async () => {
  for (const careers_url of ['https://169.254.169.254/jobs/Careers', 'http://acme.zohorecruit.com/jobs/Careers', 'https://localhost/jobs/Careers', 'nonsense', undefined]) {
    const ctx = mockCtx([page([row(1)])]);
    await assert.rejects(zoho.fetch({ name: 'Acme', provider: 'zohorecruit', careers_url }, ctx), /untrusted or invalid/);
    assert.equal(ctx.calls.length, 0, String(careers_url));
  }
});

test('a fetch rejection propagates unwrapped', async () => {
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(zoho.fetch({ name: 'Acme', careers_url: BOARD }, mockCtx([boom])), e => e === boom);
});
