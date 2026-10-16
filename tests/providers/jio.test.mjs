import test from 'node:test';
import assert from 'node:assert/strict';
import jio, { parseJioFunctions, parseJioPage, DEFAULT_FUNCTIONS } from '../../sources/providers/jio.mjs';

// Fictional fixtures in the site's markup shape.
const categories = (names) => `<ul>${names.map((n, i) => `
  <li><a id="MainContent_rptJoblist_HRFLink_${i}" href="frmfuncwisejob.aspx?func=F${i}+a=&amp;desc=D${i}/b==&amp;flag=X=">
    <span id="MainContent_rptJoblist_lblfunctional_${i}">${n}</span>
    <span id="MainContent_rptJoblist_lblfunctionjobCount_${i}">12</span> jobs</a></li>`).join('')}</ul>`;

const row = (i, id, over = {}) => {
  const r = { title: `Widget Engineer ${id} ( ${id} )`, href: `frmjobdescription.aspx?JBTITLE=T${id}+x==&amp;jbID=J${id}/y==&amp;funcCode=C=`, loc: ' Springfield', date: '01 Oct 2026', ...over };
  return `<h2><a id="MainContent_lstJoblist_hylUser_${i}" href="${r.href}">${r.title}</a></h2>
    <p><span id="MainContent_lstJoblist_Label2_${i}">${r.loc}</span>
    |&nbsp;<span id="MainContent_lstJoblist_lblfunctional_${i}">Engineering & Technology</span>
    |&nbsp;Posted <span id="MainContent_lstJoblist_Label1_${i}">${r.date}</span></p>`;
};

const listing = (rows, page, pages, state = `VS${page}`) => `<form>
  <input type="hidden" name="__EVENTTARGET" id="__EVENTTARGET" value="" />
  <input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="${state}" />
  <input type="hidden" name="__EVENTVALIDATION" id="__EVENTVALIDATION" value="EV+/=" />
  <input type="hidden" name="ctl00$HiddenfldURL" id="HiddenfldURL" />
  <input type="hidden" name="ctl00$hdnToken" id="hdnToken" value="a&amp;b" />
  ${rows.join('\n')}
  <span id="MainContent_lstJoblist_DataPager1_ctl00_CurrentPageLabel">Showing ${page} of ${pages} Pages</span></form>`;

const tenRows = (start) => Array.from({ length: 10 }, (_, i) => row(i, start + i));

// Mock transport: records every call, replies from a queue, never waits.
function mockCtx(replies, extra = {}) {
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
    ...extra,
  };
}

const PAGER = 'ctl00$MainContent$lstJoblist$DataPager1$ctl00$PageDropDownList';

test('id and explicit-only detect', () => {
  assert.equal(jio.id, 'jio');
  assert.ok(jio.detect({ provider: 'jio' })?.url);
  assert.equal(jio.detect({ careers_url: 'https://careers.jio.com/frmJobCategories.aspx' }), null);
  assert.equal(jio.detect(null), null);
});

test('default functions never include the freelancer / sales bulk', () => {
  assert.ok(DEFAULT_FUNCTIONS.includes('Engineering & Technology'));
  for (const name of DEFAULT_FUNCTIONS) assert.doesNotMatch(name, /freelancer|sales|business operations/i);
});

test('categories: names entity-decoded, hrefs kept verbatim, foreign hrefs dropped', () => {
  const html = categories(['IT &amp; Systems', 'Legal'])
    + '<a id="MainContent_rptJoblist_HRFLink_7" href="https://evil.example/frmfuncwisejob.aspx?x=1"><span id="MainContent_rptJoblist_lblfunctional_7">Evil</span></a>';
  assert.deepEqual(parseJioFunctions(html), [
    { name: 'IT & Systems', url: 'https://careers.jio.com/frmfuncwisejob.aspx?func=F0+a=&desc=D0/b==&flag=X=' },
    { name: 'Legal', url: 'https://careers.jio.com/frmfuncwisejob.aspx?func=F1+a=&desc=D1/b==&flag=X=' },
  ]);
  assert.deepEqual(parseJioFunctions(''), []);
});

test('listing: normalizes a row, reads pager and hidden fields', () => {
  const { jobs, pages, fields } = parseJioPage(listing([row(0, 101, { title: 'R&amp;D  Engineer ( 101 )' })], 1, 18), 'Acme');
  assert.equal(pages, 18);
  assert.deepEqual(jobs, [{
    title: 'R&D Engineer',
    url: 'https://careers.jio.com/frmjobdescription.aspx?JBTITLE=T101+x==&jbID=J101/y==&funcCode=C=',
    company: 'Acme',
    location: 'Springfield',
    postedAt: Date.UTC(2026, 9, 1),
  }]);
  assert.deepEqual(fields, {
    __EVENTTARGET: '', __VIEWSTATE: 'VS1', __EVENTVALIDATION: 'EV+/=', ctl00$HiddenfldURL: '', ctl00$hdnToken: 'a&b',
  });
});

test('listing: drops rows without a title or with a foreign href; bad date is omitted', () => {
  const { jobs } = parseJioPage(listing([
    row(0, 1, { title: '  ' }),
    row(1, 2, { href: 'https://evil.example/frmjobdescription.aspx?jbID=2' }),
    row(2, 3, { date: 'not a date' }),
  ], 1, 1), 'Acme');
  assert.equal(jobs.length, 1);
  assert.match(jobs[0].url, /jbID=J3\//);
  assert.equal(jobs[0].postedAt, undefined);
});

test('empty body is an empty page; a page without the WebForms form throws', () => {
  assert.deepEqual(parseJioPage('', 'Acme').jobs, []);
  assert.deepEqual(parseJioPage(null, 'Acme').jobs, []);
  assert.deepEqual(parseJioPage(listing([], 1, 1), 'Acme').jobs, []);
  assert.throws(() => parseJioPage('<html>Access denied</html>', 'Acme'), /__VIEWSTATE/);
});

test('fetch: default functions only, GET then VIEWSTATE postback, redirect:error everywhere', async () => {
  const ctx = mockCtx([
    categories(['Freelancer', 'Jio Sales Associate', 'Engineering & Technology', 'Legal']),
    listing(tenRows(100), 1, 2),
    listing([row(0, 200)], 2, 2),
    listing([row(0, 300)], 1, 1),
  ]);
  const jobs = await jio.fetch({ name: 'ExampleCo', provider: 'jio' }, ctx);
  assert.equal(jobs.length, 12);
  assert.ok(jobs.every(j => j.company === 'ExampleCo' && j.location === 'Springfield'));
  assert.equal(ctx.calls.length, 4);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');

  const [cats, p1, p2, legal] = ctx.calls;
  assert.equal(cats.url, 'https://careers.jio.com/frmJobCategories.aspx');
  assert.match(p1.url, /func=F2\+a=/); // Engineering & Technology, not the bulk functions
  assert.equal(p1.opts.method, undefined);
  assert.equal(p2.url, p1.url);
  assert.equal(p2.opts.method, 'POST');
  const body = new URLSearchParams(p2.opts.body);
  assert.equal(body.get('__VIEWSTATE'), 'VS1'); // from the previous response
  assert.equal(body.get('__EVENTVALIDATION'), 'EV+/='); // + and / survive form-encoding
  assert.equal(body.get('__EVENTTARGET'), PAGER);
  assert.equal(body.get(PAGER), '2');
  assert.match(legal.url, /func=F3\+a=/);
});

test('jio.functions is the allow-list (case-insensitive); unlisted names are skipped', async () => {
  const ctx = mockCtx([categories(['Freelancer', 'Engineering & Technology', 'Legal']), listing([row(0, 1)], 1, 1)]);
  const jobs = await jio.fetch({ name: 'Acme', jio: { functions: ['legal', 'No Such Function'] } }, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(ctx.calls.length, 2);
  assert.match(ctx.calls[1].url, /func=F2\+a=/);
});

test('own page ceiling per function stops the walk even when the site reports more', async () => {
  const ctx = mockCtx([categories(['Legal']), ...[1, 2, 3, 4].map(p => listing(tenRows(p * 100), p, 1_000_000))]);
  const jobs = await jio.fetch({ name: 'Acme', max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 4); // categories + 3 pages
  assert.equal(jobs.length, 30);
});

test('a pager that serves the same page again stops instead of looping', async () => {
  const same = () => listing(tenRows(100), 1, 50);
  const ctx = mockCtx([categories(['Legal']), same(), same(), same()]);
  const jobs = await jio.fetch({ name: 'Acme' }, ctx);
  assert.equal(jobs.length, 10);
  assert.equal(ctx.calls.length, 3);
});

test('probe: ctx.maxPages 1 makes one listing request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx([categories(['Engineering & Technology', 'Legal']), listing(tenRows(1), 1, 9), listing(tenRows(50), 1, 9)], { maxPages: 1 });
  await jio.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 2); // categories + one listing page

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(jio.fetch({ name: 'Acme' }, mockCtx([categories(['Legal']), boom], { maxPages: 1 })), e => e === boom);
});

test('a failed page keeps what was collected and moves on; all listings failing throws', async () => {
  const err = () => Object.assign(new Error('HTTP 404'), { status: 404 });
  const jobs = await jio.fetch({ name: 'Acme' }, mockCtx([
    categories(['Engineering & Technology', 'Legal']), listing(tenRows(1), 1, 3), err(), listing([row(0, 900)], 1, 1),
  ]));
  assert.equal(jobs.length, 11);

  await assert.rejects(jio.fetch({ name: 'Acme' }, mockCtx([categories(['Legal']), err()])), /HTTP 404/);
  await assert.rejects(jio.fetch({ name: 'Acme' }, mockCtx(['<html>maintenance</html>'])), /no job-function links/);
});
