import test from 'node:test';
import assert from 'node:assert/strict';
import successfactors, {
  parseTiles,
  parseTable,
  parseCsbJobs,
  cleanCsbLocation,
  csbFallbackLocation,
} from '../../sources/providers/successfactors.mjs';

// ── RMK fixtures ─────────────────────────────────────────────────────────────

// One RMK tile. `fields` become <div id="job-{id}-desktop-section-{name}-value">.
const tile = (id, title, path, fields = {}) => `
<li class="job-tile job-id-${id} job-row-index-1" data-url="${path}" data-row-index="1">
  <a class="jobTitle-link fontcolor0" href="${path}">
    ${title}
  </a>
  ${Object.entries(fields).map(([name, value]) => `
  <div id="job-${id}-desktop-section-${name}" class="section-field ${name}">
    <span id="job-${id}-desktop-section-${name}-label" aria-describedby="job-${id}-desktop-section-${name}-value">${name}</span>
    <div id="job-${id}-desktop-section-${name}-value">${value}
    </div>
  </div>`).join('')}
</li>`;

const rmkPage = (from, count) =>
  Array.from({ length: count }, (_, i) => tile(from + i, `Engineer ${from + i}`, `/job/Pune-Engineer-${from + i}-X/${from + i}/`)).join('');

// Mock RMK transport: serves `pageSize` tiles per startrow until `total`.
function rmkCtx(total, pageSize, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      const startrow = Number(new URL(url).searchParams.get('startrow'));
      return rmkPage(startrow + 1, Math.max(0, Math.min(pageSize, total - startrow)));
    },
    fetchJson: async () => ({ jobSearchResult: [], totalJobs: 0 }),
    ...extra,
  };
}

// ── CSB fixtures ─────────────────────────────────────────────────────────────

const csbRow = (id, over = {}) => ({
  response: {
    id: String(id),
    unifiedStandardTitle: `Analyst ${id}`,
    unifiedUrlTitle: `Analyst-${id}`,
    unifiedStandardStart: '6/18/26',
    jobLocationShort: ['Pune, IND-MH, IND, 411001'],
    ...over,
  },
});

// Mock CSB transport: one locale (en_US), `total` rows served 10 per page by
// the body's pageNumber. Tracks how many requests are in flight at once.
function csbCtx(total, extra = {}) {
  const calls = [];
  const state = { inFlight: 0, maxInFlight: 0 };
  return {
    calls,
    state,
    sleep: async () => {},
    fetchText: async () => '<a href="/search/?q=&amp;locale=en_US">English</a>',
    fetchJson: async (url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push({ url, opts, body });
      state.inFlight++;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      state.inFlight--;
      const from = body.pageNumber * 10;
      const count = Math.max(0, Math.min(10, total - from));
      return { totalJobs: total, jobSearchResult: Array.from({ length: count }, (_, i) => csbRow(from + i + 1)) };
    },
    ...extra,
  };
}

const CSB_ENTRY = { name: 'Acme', provider: 'successfactors', careers_url: 'https://careers.acme.example', sfVariant: 'csb' };
const RMK_ENTRY = { name: 'ExampleCo', provider: 'successfactors', careers_url: 'https://jobs.exampleco.example' };

// ── RMK: location parse ──────────────────────────────────────────────────────

test('tile with only a `location` field and no city in the slug gets that location', () => {
  const [job] = parseTiles(tile(11, 'Test Engineer', '/job/Test-Engineer/11/', { date: 'Oct 2, 2026', location: 'Bangalore, IN', dept: 'QA' }), 'https://jobs.exampleco.example');
  assert.deepEqual(job, { id: '11', title: 'Test Engineer', url: 'https://jobs.exampleco.example/job/Test-Engineer/11/', location: 'Bangalore, IN' });
});

test('`city` field wins over `location`; no field at all falls back to the slug city', () => {
  const both = parseTiles(tile(12, 'Test Engineer', '/job/Test-Engineer/12/', { location: 'IN', city: 'Pune' }), 'https://x.example');
  assert.equal(both[0].location, 'Pune');
  const slugOnly = parseTiles(tile(13, 'Azure Databricks', '/job/Pune-Azure-Databricks-INDI/13/', { country: 'India' }), 'https://x.example');
  assert.equal(slugOnly[0].location, 'Pune');
  const emptyField = parseTiles(tile(14, 'Azure Databricks', '/job/Pune-Azure-Databricks-INDI/14/', { location: ' ' }), 'https://x.example');
  assert.equal(emptyField[0].location, 'Pune');
});

// ── RMK: sfLocation scope and time budget ────────────────────────────────────

test('sfLocation is sent as locationsearch on every RMK page; absent means no parameter', async () => {
  const scoped = rmkCtx(60, 25);
  const jobs = await successfactors.fetch({ ...RMK_ENTRY, sfLocation: 'New Delhi & NCR' }, scoped);
  assert.equal(jobs.length, 60);
  assert.equal(jobs[0].company, 'ExampleCo');
  assert.equal(jobs[0].location, 'Pune');
  assert.deepEqual(scoped.calls.map((c) => new URL(c.url).searchParams.get('startrow')), ['0', '25', '50']); // the short last page ends a scoped search
  for (const c of scoped.calls) {
    assert.equal(new URL(c.url).searchParams.get('locationsearch'), 'New Delhi & NCR');
    assert.equal(c.opts.redirect, 'error');
  }

  const plain = rmkCtx(10, 25);
  await successfactors.fetch(RMK_ENTRY, plain);
  assert.equal(plain.calls[0].url, 'https://jobs.exampleco.example/tile-search-results/?startrow=0');
});

test('a scoped RMK search stops at its short last page instead of walking into the unfiltered board', async () => {
  // Server behaviour seen on Nestle: rows 0-31 are the scoped result, anything past it is the whole board.
  const calls = [];
  const ctx = { calls, sleep: async () => {}, fetchText: async (url) => {
    const start = Number(new URL(url).searchParams.get('startrow'));
    calls.push(start);
    const from = start, n = start < 30 ? 10 : start === 30 ? 2 : 10; // 30..31 is the last scoped page
    return rmkPage(from, n);
  } };
  const jobs = await successfactors.fetch({ ...RMK_ENTRY, sfLocation: 'India' }, ctx);
  assert.equal(jobs.length, 32);
  assert.deepEqual(calls, [0, 10, 20, 30]);
});

test('RMK stops at the time budget and returns the pages it has', async () => {
  let clock = 0;
  // Each page "takes" 100 s: the budget (240 s) runs out after three.
  const ctx = rmkCtx(500, 25, { now: () => clock });
  const fetchText = ctx.fetchText;
  ctx.fetchText = async (...args) => { clock += 100_000; return fetchText(...args); };
  const jobs = await successfactors.fetch(RMK_ENTRY, ctx);
  assert.equal(ctx.calls.length, 3);
  assert.equal(jobs.length, 75);
});

// ── CSB: location parse ──────────────────────────────────────────────────────

test('CSB location: dangling comma trimmed; custom city/country fields used when jobLocationShort is unset', () => {
  assert.equal(cleanCsbLocation(['Timisoara, ROU-TIM, ROU, ']), 'Timisoara, ROU-TIM, ROU');
  assert.equal(csbFallbackLocation({ custprimecity: 'Noida', custCountryRegion: ['India'], currency: ['INR'] }), 'Noida, India');
  assert.equal(csbFallbackLocation({ custprimecity: 'Others', custCountryRegion: ['France'] }), 'France');
  assert.equal(csbFallbackLocation({ id: '1', unifiedStandardTitle: 'Analyst' }), '');

  const cfg = { origin: 'https://careers.acme.example', base: 'https://careers.acme.example' };
  const jobs = parseCsbJobs({
    jobSearchResult: [
      csbRow(1),
      csbRow(2, { jobLocationShort: null, custprimecity: 'Noida', custCountryRegion: ['India'] }),
    ],
  }, cfg, 'en_US');
  assert.deepEqual(jobs.map((j) => j.location), ['Pune, IND-MH, IND, 411001', 'Noida, India']);
  assert.equal(jobs[1].url, 'https://careers.acme.example/job/Analyst-2/2-en_US');
});

// ── CSB: bounded concurrency, scope, budget, failures ────────────────────────

test('CSB pulls every page once, a few at a time, and returns rows in page order', async () => {
  const ctx = csbCtx(435);
  const jobs = await successfactors.fetch(CSB_ENTRY, ctx);
  assert.equal(jobs.length, 435);
  assert.deepEqual(jobs.map((j) => j.title), Array.from({ length: 435 }, (_, i) => `Analyst ${i + 1}`));
  assert.deepEqual(ctx.calls.map((c) => c.body.pageNumber).sort((a, b) => a - b), Array.from({ length: 44 }, (_, i) => i));
  assert.ok(ctx.state.maxInFlight > 1, 'pages after the first are fetched in parallel');
  assert.ok(ctx.state.maxInFlight <= 9, `single-digit concurrency, saw ${ctx.state.maxInFlight}`);
  for (const c of ctx.calls) {
    assert.equal(c.url, 'https://careers.acme.example/services/recruiting/v1/jobs');
    assert.equal(c.opts.redirect, 'error');
    assert.equal(c.body.location, '');
    assert.equal(c.body.sortBy, 'date');
    assert.equal('facetFilters' in c.body, false);
  }
});

test('sfLocation and sfFacets scope every CSB request', async () => {
  const ctx = csbCtx(25);
  const facets = { custCountryRegion: ['India'] };
  const jobs = await successfactors.fetch({ ...CSB_ENTRY, sfLocation: 'India', sfFacets: facets }, ctx);
  assert.equal(jobs.length, 25);
  assert.equal(ctx.calls.length, 3);
  for (const c of ctx.calls) {
    assert.equal(c.body.location, 'India');
    assert.deepEqual(c.body.facetFilters, facets);
  }
});

test('max_pages still caps a CSB locale', async () => {
  const ctx = csbCtx(435);
  const jobs = await successfactors.fetch({ ...CSB_ENTRY, max_pages: 2 }, ctx);
  assert.equal(jobs.length, 20);
  assert.equal(ctx.calls.length, 2);
});

test('a board whose total overstates its rows is walked twice at most, ids returned once', async () => {
  const ctx = csbCtx(30);
  const fetchJson = ctx.fetchJson;
  // Page 2 always repeats page 1: 30 reported, 20 distinct, and no walk finds more.
  ctx.fetchJson = (url, opts) => {
    const body = JSON.parse(opts.body);
    return fetchJson(url, body.pageNumber === 2 ? { ...opts, body: JSON.stringify({ ...body, pageNumber: 1 }) } : opts);
  };
  const jobs = await successfactors.fetch(CSB_ENTRY, ctx);
  assert.equal(jobs.length, 20);
  assert.equal(new Set(jobs.map((j) => j.url)).size, 20);
  assert.equal(ctx.calls.length, 6);
});

test('two replicas that order rows differently: the second walk recovers what the first missed', async () => {
  // Replica A serves ids 1..40 in order; replica B swaps pages 1 and 2. The
  // first walk gets A, B, A, B — page 2's rows twice, page 1's never — and the
  // second walk gets the other replica for each page.
  const calls = [];
  const rows = (from) => Array.from({ length: 10 }, (_, i) => csbRow(from + i + 1));
  const replicaA = [rows(0), rows(10), rows(20), rows(30)];
  const replicaB = [rows(0), rows(20), rows(10), rows(30)];
  const served = new Map();
  const ctx = {
    calls,
    sleep: async () => {},
    fetchText: async () => 'locale=en_US',
    fetchJson: async (url, opts) => {
      const page = JSON.parse(opts.body).pageNumber;
      calls.push(page);
      const nth = served.get(page) ?? 0;
      served.set(page, nth + 1);
      const useB = (page + nth) % 2 === 1;
      return { totalJobs: 40, jobSearchResult: (useB ? replicaB : replicaA)[page] };
    },
  };
  const jobs = await successfactors.fetch(CSB_ENTRY, ctx);
  assert.equal(calls.length, 8);
  assert.equal(jobs.length, 40);
  assert.equal(new Set(jobs.map((j) => j.url)).size, 40);
});

test('CSB stops at the time budget and returns the pages it has', async () => {
  let clock = 0;
  const ctx = csbCtx(5000, { now: () => clock });
  const fetchJson = ctx.fetchJson;
  ctx.fetchJson = async (...args) => { clock += 10_000; return fetchJson(...args); };
  const jobs = await successfactors.fetch(CSB_ENTRY, ctx);
  // 240 s budget at 10 s per request: 24 pages started before the clock ran out.
  assert.equal(ctx.calls.length, 24);
  assert.equal(jobs.length, 240);
});

test('a page that keeps failing ends the pull but keeps the pages already fetched', async () => {
  const ctx = csbCtx(200);
  const fetchJson = ctx.fetchJson;
  ctx.fetchJson = async (url, opts) => {
    if (JSON.parse(opts.body).pageNumber === 3) throw Object.assign(new Error('HTTP 403'), { status: 403 });
    return fetchJson(url, opts);
  };
  const jobs = await successfactors.fetch(CSB_ENTRY, ctx);
  assert.ok(jobs.length >= 30 && jobs.length < 200, `partial result, got ${jobs.length}`);
  assert.ok(jobs.every((j) => j.company === 'Acme' && j.location));
});

test('a transient failure on a later page is retried, not lost', async () => {
  const ctx = csbCtx(60);
  const fetchJson = ctx.fetchJson;
  let failed = false;
  ctx.fetchJson = async (url, opts) => {
    if (!failed && JSON.parse(opts.body).pageNumber === 4) {
      failed = true;
      throw Object.assign(new Error('HTTP 503'), { status: 503 });
    }
    return fetchJson(url, opts);
  };
  const jobs = await successfactors.fetch(CSB_ENTRY, ctx);
  assert.equal(jobs.length, 60);
});

test('every locale failing on its first page is a thrown error, not an empty board', async () => {
  const ctx = csbCtx(0, { fetchJson: async () => { throw Object.assign(new Error('HTTP 500'), { status: 500 }); } });
  await assert.rejects(successfactors.fetch(CSB_ENTRY, ctx), /HTTP 500/);
});

test('RMK empty shell falls back to CSB', async () => {
  const ctx = csbCtx(12, { fetchText: async (url) => (url.includes('/tile-search-results/') ? '<!DOCTYPE html>' : 'locale=en_US') });
  const jobs = await successfactors.fetch({ ...CSB_ENTRY, sfVariant: undefined }, ctx);
  assert.equal(jobs.length, 12);
});

test('parseTable reads classic j2w search rows', () => {
  const html = `<table><tr class="data-row"><td class="colTitle"><span class="jobTitle"><a href="/job/Pune-Plant-Safety-Manager-MH/871526801/" class="jobTitle-link">Plant Safety Manager</a></span></td>
  <td class="colLocation hidden-phone"><span class="jobLocation">
     Pune, MH, IN
  </span></td></tr></table>`;
  assert.deepEqual(parseTable(html, 'https://x.example'), [
    { id: '871526801', title: 'Plant Safety Manager', url: 'https://x.example/job/Pune-Plant-Safety-Manager-MH/871526801/', location: 'Pune, MH, IN' },
  ]);
});
