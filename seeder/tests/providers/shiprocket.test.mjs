import test from 'node:test';
import assert from 'node:assert/strict';
import shiprocket, { parseShiprocketPage } from '../../sources/providers/shiprocket.mjs';

const row = (slug, over = {}) => ({
  id: 1, date_gmt: '2026-09-23T12:58:14', slug, link: `https://careers.shiprocket.in/jobs/${slug}/`,
  title: { rendered: 'Growth Lead &#8211; ExampleCo' }, content: { rendered: '<p class="x">Own <strong>growth</strong> &amp; revenue.</p>' }, ...over,
});
function mockCtx(replies, extra = {}) {
  const calls = [];
  return { calls, sleep: async () => {}, fetchJson: async (url, opts) => {
    calls.push({ url, opts });
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return next;
  }, ...extra };
}

test('id and explicit-only detect', () => {
  assert.equal(shiprocket.id, 'shiprocket');
  assert.match(shiprocket.detect({ provider: 'shiprocket' }).url, /wp-json\/wp\/v2\/jobs/);
  assert.equal(shiprocket.detect({ careers_url: 'https://careers.shiprocket.in' }), null);
});

test('normalizes a row; entities decoded; location empty; GMT date; foreign hosts dropped', () => {
  const jobs = parseShiprocketPage([row('growth-lead'), row('bad', { link: 'https://evil.example/jobs/bad/' }), row('nolink', { link: 'nope' }), row('notitle', { title: { rendered: ' ' } }), row('nodate', { date_gmt: 'bad', content: null })], 'Acme');
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], { title: 'Growth Lead – ExampleCo', url: 'https://careers.shiprocket.in/jobs/growth-lead/', company: 'Acme', location: '', postedAt: Date.parse('2026-09-23T12:58:14Z'), description: 'Own growth & revenue.' });
  assert.equal(jobs[1].postedAt, undefined);
  assert.equal(jobs[1].description, undefined);
});

test('empty body or board is []; a non-array throws', () => {
  assert.deepEqual(parseShiprocketPage(null, 'Acme'), []);
  assert.deepEqual(parseShiprocketPage([], 'Acme'), []);
  assert.throws(() => parseShiprocketPage({ code: 'rest_no_route' }, 'Acme'), /array/);
});

test('fetch makes one request for a short page, with redirect:error', async () => {
  const ctx = mockCtx([[row('a'), row('b')]]);
  const jobs = await shiprocket.fetch({ name: 'Acme' }, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.match(ctx.calls[0].url, /per_page=100&page=1$/);
});

test('full pages keep paging; WordPress HTTP 400 past the end stops; ceiling holds', async () => {
  const full = (p) => Array.from({ length: 100 }, (_, i) => row(`p${p}-${i}`));
  const end = Object.assign(new Error('HTTP 400'), { status: 400 });
  assert.equal((await shiprocket.fetch({ name: 'Acme' }, mockCtx([full(1), end]))).length, 100);
  const ctx = mockCtx([full(1), full(2), full(3)]);
  await shiprocket.fetch({ name: 'Acme', max_pages: 2 }, ctx);
  assert.equal(ctx.calls.length, 2);
});

test('probe makes one request; rejections propagate; later failure keeps earlier pages', async () => {
  const boom = Object.assign(new Error('HTTP 500'), { status: 500 });
  await assert.rejects(shiprocket.fetch({ name: 'Acme' }, mockCtx(Array(10).fill(boom), { maxPages: 1 })), (e) => e === boom);
  const full = Array.from({ length: 100 }, (_, i) => row(`s${i}`));
  const ctx = mockCtx([full, boom, boom, boom, boom], { maxPages: 1 });
  assert.equal((await shiprocket.fetch({ name: 'Acme' }, ctx)).length, 100);
  assert.equal(ctx.calls.length, 1);
  assert.equal((await shiprocket.fetch({ name: 'Acme' }, mockCtx([full, ...Array(10).fill(boom)]))).length, 100);
});
