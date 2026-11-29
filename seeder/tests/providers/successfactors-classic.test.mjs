import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import classic, { resolvePortal, parseClassicPage, parsePostingDates, rowLocation } from '../../sources/providers/successfactors-classic.mjs';

// getInitialJobSearchData as DMart's portal answered it (trimmed to three postings).
const DMART = JSON.parse(readFileSync(new URL('../fixtures/successfactors-classic-dmart.json', import.meta.url), 'utf8'));
const URL_ = 'https://career10.successfactors.com/career?company=avenuesupe';
const ENTRY = { name: 'DMart', provider: 'successfactors-classic', careers_url: URL_ };
const PORTAL = resolvePortal(ENTRY);

const posting = (n, over = {}) => ({ id: 5000 + n, title: `Store Manager ${n}`, postingDate: '10/17/2026', otherValues: [], ...over });
const answer = (postings, totalCount = postings.length, over = {}) => ({
  payload: {
    filters: { configs: { filters: [{ fieldName: 'customFilter_filter3', label: 'City' }] } },
    results: {
      detailURLPrefix: '/career?career%5fns=job%5flisting&company=avenuesupe&rcm%5fsite%5flocale=en%5fUS&career_job_req_id=',
      postingCount: totalCount, postings,
      options: { pagination: { currentPage: 1, startRow: 1, endRow: 10, pageSize: 10, totalCount, increaseCandSummaryPagination: false }, sortByColumn: 'JOB_POSTING_DATE', sortOrder: 'DESC' },
      ...over,
    },
  },
});
const postingsN = (from, n) => Array.from({ length: n }, (_, i) => posting(from + i));

/** A browser ctx whose page answers DWR calls from `replies` (an Error = the proxy failed). */
function pageCtx(replies, extra = {}) {
  const calls = [];
  return {
    calls,
    transport: 'browser',
    landing: { status: 200, url: URL_ },
    sleep: async () => {},
    evaluate: async (_fn, [method, arg]) => {
      calls.push({ method, arg });
      const next = replies.shift();
      if (next instanceof Error) return { error: next.message };
      return { data: next };
    },
    ...extra,
  };
}

test('id, detect and portal parsing', () => {
  assert.equal(classic.id, 'successfactors-classic');
  assert.deepEqual(PORTAL, { origin: 'https://career10.successfactors.com', company: 'avenuesupe', pageUrl: URL_ });
  assert.equal(classic.detect(ENTRY).url, URL_);
  const narayana = 'https://career44.sapsf.com/career?company=narayanahr&site=VjItMC1hMS1z&lang=en_GB';
  assert.equal(resolvePortal({ careers_url: narayana }).pageUrl, narayana); // site and lang kept
  assert.ok(resolvePortal({ careers_url: 'https://career5.successfactors.eu/career?company=grundfosP1' }));
  assert.ok(resolvePortal({ careers_url: 'https://career15.sapsf.cn/careers?company=x' }));
  for (const bad of [
    'http://career10.successfactors.com/career?company=PI',           // not https
    'https://career10.successfactors.com.evil.example/career?company=PI',
    'https://careers.joinhgs.com/career?company=PI',                   // RMK host: successfactors.mjs
    'https://performancemanager.successfactors.eu/sf/careers/jobsearch?bplte_company=gmrenterpr',
    'https://career10.successfactors.com/career',                      // no company
    'https://career10.successfactors.com/career?company=a/../b',
    'https://career10.successfactors.com/login?company=PI',
    'not a url', null, undefined, 7,
  ]) assert.equal(classic.detect({ careers_url: bad }), null, String(bad));
  assert.equal(classic.detect(null), null);
});

test('normalizes a live answer: detail URL from the prefix, location from labelled columns, date', () => {
  const { jobs, total, rows } = parseClassicPage(DMART, 'DMart', PORTAL);
  assert.equal(total, 3);
  assert.equal(rows, 3);
  assert.deepEqual(jobs[0], {
    title: 'FLOOR_CORE FMCG NFOOD',
    url: 'https://career10.successfactors.com/career?career%5fns=job%5flisting&company=avenuesupe&navBarLevel=JOB%5fSEARCH&rcm%5fsite%5flocale=en%5fUS&career_job_req_id=140329',
    company: 'DMart',
    location: 'Ratnagiri, Maharashtra', // "Cities" before "Location"; the empty "Entity" is not a location
    postedAt: Date.UTC(2026, 9, 17),
  });
});

test('location: JSON-labelled values, cut short values, entities, no location columns', () => {
  const labels = new Map([['filter1', 'Country'], ['filter2', 'Job Function'], ['filter6', 'Location']]);
  const row = { otherValues: [[
    { fieldId: 'location_obj', longVal: '["Location",1,"Bangalore, Block C2 (Floor 4), Brigade Tech Gardens"]', shortVal: '["Location",1,"Bangalore, Block C2 (F...' },
    { fieldId: 'mfield2', shortVal: '["Posting Country","India"]' },
    { fieldId: 'mfield1', shortVal: '["Experience Level","Professionals"]' },
    { fieldId: 'filter2', shortVal: 'Sales &amp; Marketing' },
  ], [{ fieldId: 'filter6', shortVal: 'Tamil Nadu &amp; Kerala' }, { fieldId: 'filter1', shortVal: 'India' }]] };
  assert.equal(rowLocation(row, labels), 'Bangalore, Block C2 (Floor 4), Brigade Tech Gardens, Tamil Nadu & Kerala, India');
  assert.equal(rowLocation({ otherValues: [[{ fieldId: 'filter6', shortVal: 'Very long site name tha...' }]] }, labels), '');
  assert.equal(rowLocation({ otherValues: [] }, labels), '');
  assert.equal(rowLocation({}, labels), '');
});

test('posting dates follow the site locale; a contradicting row wins; junk is undefined', () => {
  const iso = a => a.map(x => (x === undefined ? x : new Date(x).toISOString().slice(0, 10)));
  assert.deepEqual(iso(parsePostingDates(['10/05/2026', '10/13/2026'], 'en_US')), ['2026-10-05', '2026-10-13']);
  assert.deepEqual(iso(parsePostingDates(['10/05/2026'], 'en_GB')), ['2026-05-10']);
  assert.deepEqual(iso(parsePostingDates(['10/05/2026', '19/10/2026'])), ['2026-05-10', '2026-10-19']);
  assert.deepEqual(iso(parsePostingDates(['10/05/2026', '10/13/2026'], 'en_GB')), ['2026-10-05', '2026-10-13']);
  assert.deepEqual(iso(parsePostingDates(['17.10.2026'], 'de_DE')), ['2026-10-17']);
  assert.deepEqual(parsePostingDates(['soon', null, '13/13/2026']), [undefined, undefined, undefined]);
  const gb = answer([posting(1, { postingDate: '05/10/2026' })], 1, {
    detailURLPrefix: '/career?career%5fns=job%5flisting&company=x&rcm%5fsite%5flocale=en%5fGB&career_job_req_id=' });
  assert.equal(parseClassicPage(gb, 'X', PORTAL).jobs[0].postedAt, Date.UTC(2026, 9, 5));
});

test('drops rows without a title or id; an undocumented shape throws; an empty board is []', () => {
  const { jobs } = parseClassicPage(answer([posting(1, { title: ' ' }), posting(2, { id: null }), null, posting(3, { title: 'R&amp;D Lead' })]), 'D', PORTAL);
  assert.deepEqual(jobs.map(j => j.title), ['R&D Lead']);
  assert.deepEqual(parseClassicPage(answer([], 0), 'D', PORTAL).jobs, []);
  assert.deepEqual(parseClassicPage(answer(undefined, 0), 'D', PORTAL).jobs, []);
  assert.throws(() => parseClassicPage({ hello: 1 }, 'D', PORTAL), /hello/);
  assert.throws(() => parseClassicPage(null, 'D', PORTAL), /results/);
  assert.throws(() => parseClassicPage(answer('x'), 'D', PORTAL), /array/);
  const noPrefix = parseClassicPage(answer([posting(1)], 1, { detailURLPrefix: 'https://evil.example/?id=' }), 'D', PORTAL);
  assert.equal(noPrefix.jobs[0].url, 'https://career10.successfactors.com/career?career_ns=job_listing&company=avenuesupe&navBarLevel=JOB_SEARCH&career_job_req_id=5001');
});

test('fetch: the page\'s own calls, getInitialJobSearchData then search with its pagination', async () => {
  const ctx = pageCtx([answer(postingsN(0, 10), 25), answer(postingsN(10, 10), 25), answer(postingsN(20, 5), 25)]);
  const jobs = await classic.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 25);
  assert.equal(jobs.total_reported, 25);
  assert.deepEqual(ctx.calls.map(c => c.method), ['getInitialJobSearchData', 'search', 'search']);
  assert.equal(ctx.calls[0].arg.filterOnly, '');
  assert.deepEqual(ctx.calls[2].arg, {
    pagination: { currentPage: 3, startRow: 21, endRow: 30, pageSize: 10, totalCount: 25, increaseCandSummaryPagination: false },
    sortByColumn: 'JOB_POSTING_DATE', sortOrder: 'DESC',
  });
});

test('fetch: a page that ignores paging cannot loop; max_pages and ctx.maxPages bound the walk', async () => {
  const same = () => answer(postingsN(0, 10), 500);
  const looping = pageCtx([same(), same(), same(), same()]);
  assert.equal((await classic.fetch(ENTRY, looping)).length, 10);
  assert.equal(looping.calls.length, 3); // page 2 asked twice, then done

  // one stale answer (page 1 again) is asked once more, and the walk goes on
  const stale = pageCtx([answer(postingsN(0, 10), 25), answer(postingsN(0, 10), 25), answer(postingsN(10, 10), 25), answer(postingsN(20, 5), 25)]);
  assert.equal((await classic.fetch(ENTRY, stale)).length, 25);
  assert.deepEqual(stale.calls.map(c => c.arg.pagination?.currentPage), [undefined, 2, 2, 3]);

  const orig = console.warn;
  const warnings = [];
  console.warn = m => warnings.push(m);
  try {
    const capped = pageCtx([answer(postingsN(0, 10), 500), answer(postingsN(10, 10), 500), answer(postingsN(20, 10), 500)]);
    assert.equal((await classic.fetch({ ...ENTRY, max_pages: 2 }, capped)).length, 20);
    assert.equal(capped.calls.length, 2);
    assert.match(warnings.at(-1), /raise max_pages/);

    warnings.length = 0;
    const broke = pageCtx([answer(postingsN(0, 10), 500), new Error('DWR search: boom')]);
    assert.equal((await classic.fetch(ENTRY, broke)).length, 10);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /stopped at page 2/);
  } finally { console.warn = orig; }

  const probe = pageCtx([answer(postingsN(0, 10), 500), same()], { maxPages: 1 });
  await classic.fetch(ENTRY, probe);
  assert.equal(probe.calls.length, 1);
  await assert.rejects(classic.fetch(ENTRY, pageCtx([answer(postingsN(0, 10), 500), new Error('budget')], { maxPages: 2 })), /budget/);
});

test('fetch: a blocked, redirected or proxy-less page is not a board; no portal throws before any call', async () => {
  const blocked = pageCtx([answer([posting(1)])], { landing: { status: 403, url: URL_ } });
  await assert.rejects(classic.fetch(ENTRY, blocked), e => e.status === 403 && /not a board/.test(e.message));
  assert.equal(blocked.calls.length, 0);

  const login = pageCtx([answer([posting(1)])], { landing: { status: 200, url: 'https://login.microsoftonline.com/x/saml2' } });
  await assert.rejects(classic.fetch(ENTRY, login), /login/);
  assert.equal(login.calls.length, 0);

  await assert.rejects(classic.fetch(ENTRY, pageCtx([new Error('no careerJobSearchControllerASProxy.getInitialJobSearchData on the page (title "Access Denied")')])), /Access Denied/);

  const none = pageCtx([]);
  await assert.rejects(classic.fetch({ name: 'X', careers_url: 'https://evil.example/career?company=x' }, none), /careers_url/);
  assert.equal(none.calls.length, 0);
});

test('dwrCall: an unknown-tenant error page is named in the error', async () => {
  const { dwrCall } = await import('../../sources/providers/successfactors-classic.mjs');
  globalThis.document = { title: '', querySelector: () => ({ textContent: '  An error occurred while\n processing your request.  ' }) };
  try {
    const r = await dwrCall(['getInitialJobSearchData', {}, 1000]);
    assert.equal(r.noProxy, true);
    assert.match(r.error, /tenant error "An error occurred while processing your request\."/);
  } finally { delete globalThis.document; }
});
