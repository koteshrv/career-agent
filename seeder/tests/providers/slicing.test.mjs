// Fake capped APIs: each board is larger than one query can return, and the
// provider must reach every posting by slicing on the facets the API offers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickFacet, report, sliceCrawl } from '../../sources/providers/_slicing.mjs';
import workday, { WORKDAY_CAP } from '../../sources/providers/workday.mjs';
import oracle, { ORACLE_WINDOW } from '../../sources/providers/oraclecloud.mjs';
import phenom, { PHENOM_WINDOW } from '../../sources/providers/phenom.mjs';
import feishu, { FEISHU_WINDOW } from '../../sources/providers/feishu-jobs.mjs';
import eightfold from '../../sources/providers/eightfold.mjs';
import { completeness } from '../../sources/bridge.mjs';

// A board of n postings spread over countries (weights), 4 cities per country
// and 6 categories.
function board(n, countries) {
  const names = Object.keys(countries);
  const weights = Object.values(countries);
  const sum = weights.reduce((a, b) => a + b, 0);
  const out = [];
  let id = 0;
  names.forEach((c, i) => {
    const k = Math.round((n * weights[i]) / sum);
    for (let j = 0; j < k; j++) {
      out.push({ id: String(++id), country: c, city: `${c}-city${j % 4}`, category: `cat${j % 6}`, age: j % 3 === 0 ? 'old' : 'new' });
    }
  });
  return out;
}
const countBy = (rows, k) => rows.reduce((m, r) => m.set(r[k], (m.get(r[k]) || 0) + 1), new Map());
const silent = { log: () => {} };
const noSleep = async () => {};

test('sliceCrawl: a capped fake API is crawled completely by recursive slicing', async () => {
  const rows = board(5000, { A: 5, B: 3, C: 2 }); // A 2500, B 1500, C 1000 (all >= cap 1000)
  const cap = 1000;
  const match = (f) => rows.filter((r) => Object.entries(f).every(([k, v]) => r[k] === v));
  const facet = (sel, k, exclusive) => ({ dim: k, exclusive, values: [...countBy(sel, k)].map(([id, count]) => ({ id, count })) });
  let probes = 0;
  const jobs = await sliceCrawl({
    ...silent,
    cap,
    order: ['country', 'city'],
    probe: async (f) => {
      probes++;
      const sel = match(f);
      return { total: Math.min(sel.length, cap), facets: [facet(sel, 'country', true), facet(sel, 'city', true)], sel };
    },
    fetchAll: async (f, p) => p.sel.slice(0, cap).map((r) => ({ url: `https://x/${r.id}` })),
  });
  assert.equal(jobs.length, 5000);
  assert.equal(jobs.total_reported, 5000); // the capped root total is rebuilt from the slices
  assert.equal(jobs.truncated, false);
  // Every country is itself at the cap, so the 12 cities (all under it) are
  // the cheaper complete split: one probe each, no second level.
  assert.equal(jobs.slices, 12);
  assert.equal(probes, 1 + 12);
});

test('sliceCrawl: nothing left to split on keeps what the cap allows and flags truncation', async () => {
  const jobs = await sliceCrawl({
    ...silent,
    cap: 100,
    probe: async () => ({ total: 100, facets: [] }),
    fetchAll: async () => Array.from({ length: 100 }, (_, i) => ({ url: `u${i}` })),
  });
  assert.equal(jobs.length, 100);
  assert.equal(jobs.truncated, true);
});

test('sliceCrawl: a failing slice is skipped, flagged, and the others are kept', async () => {
  const jobs = await sliceCrawl({
    ...silent,
    cap: 10,
    probe: async (f) => {
      if (f.c === 'bad') throw new Error('HTTP 500');
      return { total: f.c ? 5 : 10, facets: [{ dim: 'c', values: [{ id: 'ok', count: 5 }, { id: 'bad', count: 5 }] }] };
    },
    fetchAll: async (f) => Array.from({ length: 5 }, (_, i) => ({ url: `${f.c}${i}` })),
  });
  assert.equal(jobs.length, 5);
  assert.equal(jobs.truncated, true);
  assert.equal(jobs.total_reported, 10);
});

test('pickFacet: prefers a covering facet, cheapest first; ignores a non-covering one under the cap', () => {
  const f = (dim, counts) => ({ dim, values: counts.map((count, i) => ({ id: `${dim}${i}`, count })) });
  assert.equal(pickFacet([f('many', Array(50).fill(100)), f('few', [2600, 2400])], {}, 5000, 2000).dim, 'many');
  assert.equal(pickFacet([f('few', [1900, 1900, 1200]), f('many', Array(50).fill(100))], {}, 5000, 2000).dim, 'few');
  assert.equal(pickFacet([f('top10', [500, 400])], {}, 5000, 2000), null);   // reaches less than the cap does
  assert.equal(pickFacet([f('used', [10, 10])], { used: 'x' }, 20, 10), null);
});

test('report: tags are invisible to deepEqual; bridge completeness reads them', () => {
  const jobs = report([{ url: 'a' }], { total: 3 });
  assert.deepEqual(jobs, [{ url: 'a' }]);
  assert.deepEqual(completeness({ id: 'x' }, jobs), { total_reported: 3, truncated: true });
  assert.deepEqual(completeness({ id: 'gh', complete: true }, [{}, {}]), { total_reported: 2, truncated: false });
  assert.deepEqual(completeness({ id: 'y' }, [{}]), { total_reported: null, truncated: false });
});

// ---------------------------------------------------------------- Workday
// CXS: total saturates at 2,000 and offsets past it repeat nothing; facets
// (with counts for the current selection) arrive nested like the live API.
function fakeWorkday(rows) {
  const calls = [];
  return {
    calls,
    sleep: noSleep,
    fetchJson: async (url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      const sel = rows.filter((r) => Object.entries(body.appliedFacets).every(([k, v]) => v.includes(k === 'locationCountry' ? r.country : k === 'locations' ? r.city : r.category)));
      const facet = (param, key) => ({ facetParameter: param, values: [...countBy(sel, key)].map(([id, count]) => ({ descriptor: id, id, count })) });
      const reachable = body.offset < WORKDAY_CAP ? sel.slice(body.offset, Math.min(body.offset + Number(body.limit), WORKDAY_CAP)) : [];
      return {
        total: Math.min(sel.length, WORKDAY_CAP),
        jobPostings: reachable.map((r) => ({ title: `Job ${r.id}`, externalPath: `/job/${r.city}/Job_${r.id}`, locationsText: r.city, postedOn: 'Posted 30+ Days Ago' })),
        facets: [
          facet('jobFamilyGroup', 'category'),
          { facetParameter: 'locationMainGroup', values: [facet('locationCountry', 'country'), facet('locations', 'city')] },
        ],
      };
    },
  };
}

test('workday: a 7,000-posting board behind the 2,000 cap is fetched completely', async () => {
  const rows = board(7000, { India: 4, 'United States': 2, Germany: 1 }); // 4000 / 2000 / 1000
  const ctx = fakeWorkday(rows);
  const jobs = await workday.fetch({ name: 'Acme', careers_url: 'https://acme.wd1.myworkdayjobs.com/External' }, ctx);
  assert.equal(jobs.length, 7000);
  assert.equal(new Set(jobs.map((j) => j.url)).size, 7000);
  assert.equal(jobs.truncated, false);
  assert.ok(jobs.total_reported >= 7000);
  assert.ok(ctx.calls.every((b) => b.offset < WORKDAY_CAP));
});

test('workday: a board under the cap is one query, with its total reported', async () => {
  const ctx = fakeWorkday(board(50, { India: 1 }));
  const jobs = await workday.fetch({ name: 'Acme', careers_url: 'https://acme.wd1.myworkdayjobs.com/External' }, ctx);
  assert.equal(jobs.length, 50);
  assert.equal(jobs.total_reported, 50);
  assert.equal(jobs.truncated, false);
  assert.ok(ctx.calls.every((b) => Object.keys(b.appliedFacets).length === 0));
});

// ------------------------------------------------------------- Oracle HCM
// Offsets below 10,000 only; sortBy flips the order; facets are top-10 lists.
function fakeOracle(rows) {
  const calls = [];
  return {
    calls,
    sleep: noSleep,
    fetchJson: async (url) => {
      const finder = decodeURIComponent(new URL(url).searchParams.get('finder'));
      const p = Object.fromEntries(finder.replace(/^findReqs;/, '').split(',').map((kv) => kv.split('=')));
      calls.push(p);
      let sel = rows.filter((r) => (!p.selectedPostingDatesFacet || (p.selectedPostingDatesFacet === '31') === (r.age === 'old'))
        && (!p.selectedCategoriesFacet || p.selectedCategoriesFacet === r.category));
      // Postings share posting dates (1,000 a day) and keep their tie order
      // (by id) under both sorts, like the live API.
      const day = (r) => Math.floor(Number(r.id) / 1000);
      const dir = p.sortBy === 'POSTING_DATES_ASC' ? 1 : -1;
      sel = [...sel].sort((a, b) => dir * (day(a) - day(b)) || Number(a.id) - Number(b.id));
      const offset = Number(p.offset);
      const list = offset < ORACLE_WINDOW ? sel.slice(offset, offset + Number(p.limit)) : [];
      const old = sel.filter((r) => r.age === 'old').length;
      // The live API lists a facet's top 10 values; three here, so it never covers the board.
      const top = (k) => [...countBy(sel, k)].slice(0, 3).map(([Id, TotalCount]) => ({ Id, Name: Id, TotalCount }));
      return {
        items: [{
          TotalJobsCount: offset < ORACLE_WINDOW ? sel.length : 0,
          requisitionList: list.map((r) => ({ Id: r.id, Title: `Job ${r.id}`, PrimaryLocation: r.city })),
          postingDatesFacet: [{ Id: 7, TotalCount: 1 }, { Id: 30, TotalCount: sel.length - old }, { Id: 31, TotalCount: old }].filter((v) => v.TotalCount),
          categoriesFacet: top('category'),
          locationsFacet: [{ Id: 'IN', TotalCount: sel.length }],
        }],
      };
    },
  };
}
const ORACLE_ENTRY = { name: 'Acme', careers_url: 'https://acme.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/jobs' };

test('oraclecloud: 16,455 postings (Kotak) past the 10,000 offset window via the reverse sort', async () => {
  const ctx = fakeOracle(board(16455, { India: 1 }));
  const jobs = await oracle.fetch({ ...ORACLE_ENTRY, max_pages: 100 }, ctx);
  assert.equal(jobs.length, 16455);
  assert.equal(jobs.total_reported, 16455);
  assert.equal(jobs.truncated, false);
  assert.ok(ctx.calls.some((c) => c.sortBy === 'POSTING_DATES_ASC'));
});

test('oraclecloud: 26,000 postings are sliced by posting-date bucket, then read from both ends', async () => {
  const ctx = fakeOracle(board(26000, { India: 1 })); // 17,333 under 30 days, 8,667 older
  const jobs = await oracle.fetch(ORACLE_ENTRY, ctx);
  assert.equal(jobs.length, 26000);
  assert.equal(jobs.truncated, false);
  assert.equal(jobs.slices, 2);
  assert.ok(ctx.calls.some((c) => c.selectedPostingDatesFacet === '31'));
  assert.ok(!ctx.calls.some((c) => c.selectedPostingDatesFacet === '7')); // nested inside the 30-day bucket
});

// ----------------------------------------------------------------- Phenom
function fakePhenom(rows) {
  return {
    sleep: noSleep,
    fetchJson: async (url, opts) => {
      const b = JSON.parse(opts.body);
      const sel = rows.filter((r) => (!b.selected_fields.country || b.selected_fields.country.includes(r.country))
        && (!b.selected_fields.city || b.selected_fields.city.includes(r.city)));
      const list = b.from < PHENOM_WINDOW ? sel.slice(b.from, Math.min(b.from + b.size, PHENOM_WINDOW)) : [];
      return {
        refineSearch: {
          totalHits: sel.length,
          data: {
            jobs: list.map((r) => ({ jobId: r.id, title: `Job ${r.id}`, city: r.city, country: r.country })),
            aggregations: [
              { field: 'country', value: Object.fromEntries(countBy(sel, 'country')) },
              { field: 'city', value: Object.fromEntries(countBy(sel, 'city')) },
            ],
          },
        },
      };
    },
  };
}

test('phenom: 14,000 postings (past the window and the old 20-page default) are fetched completely', async () => {
  const jobs = await phenom.fetch({ name: 'Acme', careers_url: 'https://careers.acme.example' }, fakePhenom(board(14000, { India: 1, Poland: 1 })));
  assert.equal(jobs.length, 14000);
  assert.equal(jobs.total_reported, 14000);
  assert.equal(jobs.truncated, false);
});

// --------------------------------------------------- Feishu Jobs (ByteDance)
// count saturates at 10,000; filters come from the tenant's config endpoint.
function fakeFeishu(rows) {
  const categories = [...new Set(rows.map((r) => r.category))];
  const calls = [];
  return {
    calls,
    sleep: noSleep,
    fetchJson: async (url, opts) => {
      if (url.endsWith('/api/v1/config/job/filters/2')) {
        return { code: 0, data: { job_type_list: categories.map((id) => ({ id })), city_list: [{ code: 'CT_1' }] } };
      }
      const b = JSON.parse(opts.body);
      calls.push(b);
      const sel = rows.filter((r) => !b.job_category_id_list || b.job_category_id_list.includes(r.category));
      const list = b.offset < FEISHU_WINDOW ? sel.slice(b.offset, b.offset + b.limit) : [];
      return { code: 0, data: { count: Math.min(sel.length, FEISHU_WINDOW), job_post_list: list.map((r) => ({ id: r.id, title: `Job ${r.id}`, city_list: [{ name: r.city }] })) } };
    },
  };
}

test('feishu-jobs: 24,000 postings (ByteDance-sized) behind the 10,000 window are fetched by category', async () => {
  const ctx = fakeFeishu(board(24000, { CN: 1 }));
  const jobs = await feishu.fetch({ name: 'ByteDance', careers_url: 'https://jobs.bytedance.com' }, ctx);
  assert.equal(jobs.length, 24000);
  assert.equal(jobs.total_reported, 24000);
  assert.equal(jobs.truncated, false);
  assert.ok(ctx.calls.every((b) => b.offset < FEISHU_WINDOW));
});

// ---------------------------------------------------------- Eightfold PCSX
function fakePcsx(rows) {
  return {
    sleep: noSleep,
    fetchJson: async () => { throw Object.assign(new Error('HTTP 403'), { status: 403, body: 'Not authorized for PCSX' }); },
    fetchResponse: async (url) => {
      const u = new URL(url);
      const loc = u.searchParams.get('location');
      const sel = rows.filter((r) => !loc || r.country === loc);
      const start = Number(u.searchParams.get('start'));
      const body = {
        data: {
          count: sel.length,
          positions: sel.slice(start, start + 10).map((r) => ({ id: r.id, name: `Job ${r.id}`, locations: [r.country] })),
          filterDef: { facets: { locations: [['Remote', 999999], ...[...countBy(sel, 'country')]] } },
        },
      };
      return new Response(JSON.stringify(body), { headers: [['set-cookie', '_vs=1']] });
    },
  };
}

test('eightfold PCSX: 10,500 postings past the 1,000-page ceiling are sliced by location', async () => {
  const jobs = await eightfold.fetch({ name: 'Acme', careers_url: 'https://acme.eightfold.ai/careers?domain=acme.com' }, fakePcsx(board(10500, { India: 1, Japan: 1 })));
  assert.equal(jobs.length, 10500);
  assert.equal(jobs.truncated, false);
  assert.equal(jobs.slices, 2);
});

// ------------------------------------------------- Workday country mode
test('workday: countries ["India"] lists only the India facet and reports its total', async () => {
  const rows = board(300, { India: 1, 'United States': 2 }); // 100 / 200
  const ctx = fakeWorkday(rows);
  const jobs = await workday.fetch({ name: 'Acme', countries: ['india'], careers_url: 'https://acme.wd1.myworkdayjobs.com/External' }, ctx);
  assert.equal(jobs.length, 100);
  assert.equal(jobs.total_reported, 100);
  assert.equal(jobs.country_filter, 'applied');
  assert.equal(completeness({ id: 'workday' }, jobs).country_filter, 'applied');
  assert.deepEqual(ctx.calls.at(-1).appliedFacets, { locationCountry: ['India'] });
});

test('workday: a board with no Indian jobs returns 0 after one request', async () => {
  const ctx = fakeWorkday(board(500, { 'United States': 1 }));
  const jobs = await workday.fetch({ name: 'Acme', countries: ['India'], careers_url: 'https://acme.wd1.myworkdayjobs.com/External' }, ctx);
  assert.equal(jobs.length, 0);
  assert.equal(jobs.total_reported, 0);
  assert.equal(jobs.country_filter, 'empty');
  assert.equal(ctx.calls.length, 1);
});

test('workday: no country facet falls back to the full listing, tagged unavailable', async () => {
  const ctx = {
    sleep: noSleep,
    fetchJson: async () => ({ total: 2, jobPostings: [{ title: 'A', externalPath: '/job/X/A_1' }, { title: 'B', externalPath: '/job/X/B_2' }], facets: [{ facetParameter: 'jobFamilyGroup', values: [{ id: 'a', descriptor: 'A', count: 2 }] }] }),
  };
  const jobs = await workday.fetch({ name: 'Acme', countries: ['India'], careers_url: 'https://acme.wd1.myworkdayjobs.com/External' }, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(jobs.total_reported, 2);
  assert.equal(jobs.country_filter, 'unavailable');
});

test('workday: default (no countries) is unchanged and untagged', async () => {
  const jobs = await workday.fetch({ name: 'Acme', careers_url: 'https://acme.wd1.myworkdayjobs.com/External' }, fakeWorkday(board(30, { India: 1 })));
  assert.equal(jobs.country_filter, undefined);
});

test('workday: without a country facet, location values naming the country are applied', async () => {
  const seen = [];
  const ctx = {
    sleep: noSleep,
    fetchJson: async (url, opts) => {
      const b = JSON.parse(opts.body); seen.push(b);
      return { total: 1, jobPostings: [{ title: 'A', externalPath: '/job/Pune/A_1', locationsText: 'Pune, India' }],
        facets: [{ facetParameter: 'locationMainGroup', values: [{ facetParameter: 'locations', values: [{ id: 'l1', descriptor: 'Pune, India', count: 1 }, { id: 'l2', descriptor: 'IN-Indianapolis', count: 5 }, { id: 'l3', descriptor: 'Austin', count: 9 }] }] }] };
    },
  };
  const jobs = await workday.fetch({ name: 'Acme', countries: ['India'], careers_url: 'https://acme.wd1.myworkdayjobs.com/External' }, ctx);
  assert.equal(jobs.country_filter, 'applied-via-locations');
  assert.deepEqual(seen.at(-1).appliedFacets, { locations: ['l1'] });
});

test('workday: a capped board with no country handle falls back to keyword search, kept where the location names the country', async () => {
  const ctx = {
    sleep: noSleep,
    fetchJson: async (url, opts) => {
      const b = JSON.parse(opts.body);
      if (!b.searchText) return { total: 2000, jobPostings: [], facets: [] };
      return { total: 3, jobPostings: [
        { title: 'A', externalPath: '/job/Pune/A_1', locationsText: 'Pune, India' },
        { title: 'B', externalPath: '/job/Indy/B_2', locationsText: 'IN-Indianapolis' },
        { title: 'C', externalPath: '/job/Multi/C_3', locationsText: '3 Locations' }], facets: [] };
    },
  };
  const jobs = await workday.fetch({ name: 'Acme', countries: ['India'], careers_url: 'https://acme.wd1.myworkdayjobs.com/External' }, ctx);
  assert.equal(jobs.country_filter, 'keyword');
  assert.deepEqual(jobs.map((j) => j.title), ['A']);
  assert.equal(jobs.total_reported, 1);
});
