import test from 'node:test';
import assert from 'node:assert/strict';
import globallogic, { parseGlobalLogicPage } from '../../sources/providers/globallogic.mjs';

const card = (n, over = {}) => `
  <a href="${over.href ?? `https://www.globallogic.com/careers/engineer-${n}-irc${n}/`}" class="job_box">
    <div class="top_area">
      ${(over.locations ?? ['India', 'Bangalore']).map(l => `<span class="job_location">${l}</span>`).join('\n')}
      <span class="job_tag">Hybrid</span>
    </div>
    <h4>${over.title ?? `Engineer ${n} IRC${n}`}</h4>
  </a>`;
const page = (cards, total) => `<html><head><title>Careers</title></head><body>
  <div class="career_open_roles_tag">\n ${total} Open positions </div>
  <div class="career_filter_result">${cards.join('')}</div></body></html>`;
const fullPage = (start, total) => page(Array.from({ length: 10 }, (_, i) => card(start + i)), total);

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

test('id and explicit-only detect', () => {
  assert.equal(globallogic.id, 'globallogic');
  assert.ok(globallogic.detect({ provider: 'globallogic' })?.url);
  assert.equal(globallogic.detect({ careers_url: 'https://www.globallogic.com/career-search-page/' }), null);
  assert.equal(globallogic.detect(null), null);
});

test('normalizes a card: entity-decoded title, locations joined, work-model tag ignored', () => {
  const { jobs, total, rows } = parseGlobalLogicPage(page([
    card(7, { title: 'R&amp;D Engineer (C++ &#8211; Embedded) IRC7', locations: ['Poland', 'Krak&oacute;w'] }),
  ], 625), 'Acme');
  assert.equal(total, 625);
  assert.equal(rows, 1);
  assert.deepEqual(jobs, [{
    title: 'R&D Engineer (C++ – Embedded) IRC7',
    url: 'https://www.globallogic.com/careers/engineer-7-irc7/',
    company: 'Acme',
    location: 'Poland, Kraków',
  }]);
});

test('drops cards without a title or with an off-site / non-https link, keeps the rest', () => {
  const { jobs, rows } = parseGlobalLogicPage(page([
    card(1, { title: '  ' }),
    card(2, { href: 'https://evil.example/careers/x/' }),
    card(3, { href: 'http://www.globallogic.com/careers/x/' }),
    card(4, { href: 'http://[bad' }),
    card(5, { locations: [] }),
  ], 5), 'Acme');
  assert.equal(rows, 5);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://www.globallogic.com/careers/engineer-5-irc5/');
  assert.equal(jobs[0].location, '');
});

test('empty body or empty list is an empty board; a page that is not the list throws', () => {
  assert.deepEqual(parseGlobalLogicPage(null, 'Acme').jobs, []);
  assert.deepEqual(parseGlobalLogicPage('', 'Acme').jobs, []);
  assert.deepEqual(parseGlobalLogicPage(page([], 0), 'Acme').jobs, []);
  assert.throws(() => parseGlobalLogicPage('<html><head><title>Request unsuccessful</title></head><body><iframe src="/_Incapsula_Resource"></iframe></body></html>', 'Acme'), /Request unsuccessful/);
});

test('fetch walks /page/N/ up to the reported total with redirect:error on every request', async () => {
  const ctx = mockCtx([fullPage(1, 25), fullPage(11, 25), page([card(21), card(22), card(23), card(24), card(25)], 25)]);
  const jobs = await globallogic.fetch({ name: 'Acme', provider: 'globallogic' }, ctx);
  assert.equal(jobs.length, 25);
  assert.ok(jobs.every(j => j.company === 'Acme'));
  assert.deepEqual(ctx.calls.map(c => c.url), [
    'https://www.globallogic.com/career-search-page/',
    'https://www.globallogic.com/career-search-page/page/2/',
    'https://www.globallogic.com/career-search-page/page/3/',
  ]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
});

test('a page with no cards ends the walk; repeated cards are not duplicated', async () => {
  const ctx = mockCtx([fullPage(1, 999), fullPage(1, 999), page([], 999), fullPage(50, 999)]);
  const jobs = await globallogic.fetch({ name: 'Acme' }, ctx);
  assert.equal(jobs.length, 10);
  assert.equal(ctx.calls.length, 3);
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const ctx = mockCtx([1, 11, 21, 31].map(s => fullPage(s, 1_000_000)));
  const warnings = [];
  const warn = console.warn;
  console.warn = (m) => warnings.push(m);
  try {
    await globallogic.fetch({ name: 'Acme', max_pages: 3 }, ctx);
  } finally {
    console.warn = warn;
  }
  assert.equal(ctx.calls.length, 3);
  assert.match(warnings.join('\n'), /raise max_pages/);
});

test('probe: ctx.maxPages 1 makes exactly one request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx([fullPage(1, 900), fullPage(11, 900)], { maxPages: 1 });
  await globallogic.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(globallogic.fetch({ name: 'Acme' }, mockCtx([boom], { maxPages: 1 })), e => e === boom);
});

test('a failure on a later page keeps the pages already collected, without the max_pages warning', async () => {
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  const warnings = [];
  const warn = console.warn;
  console.warn = (m) => warnings.push(m);
  let jobs;
  try {
    jobs = await globallogic.fetch({ name: 'Acme' }, mockCtx([fullPage(1, 900), err]));
  } finally {
    console.warn = warn;
  }
  assert.equal(jobs.length, 10);
  assert.doesNotMatch(warnings.join('\n'), /raise max_pages/);
});
