import test from 'node:test';
import assert from 'node:assert/strict';
import brillio, { parseBrillioListing } from '../../sources/providers/brillio.mjs';

const card = (id, { title = `Engineer &#8211; R${id}`, location = 'Springfield,  India', href } = {}) => `
  <div class="job-listing__item">
    <h4 class="title"><strong>${title}</strong></h4>
    <p class="location">${location}</p>
    <div class="info-group"><span class="info-pills">Widgets</span></div>
    <h4 class="description-title">Job Overview</h4>
    <p class="description">Build widgets.... <a class="see-more" href="${href ?? `https://careers.brillio.com/job-details?job-id=${id}`}">See more</a></p>
    <a href="${href ?? `https://careers.brillio.com/job-details?job-id=${id}`}" class="btn btn-cta"> Apply </a>
  </div>`;
const page = (cards) => `<html><body><div class="job-listing__list" id="job-results">${cards.join('')}</div></body></html>`;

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

test('id and explicit-only detect', () => {
  assert.equal(brillio.id, 'brillio');
  assert.ok(brillio.detect({ provider: 'brillio' })?.url);
  assert.equal(brillio.detect({ careers_url: 'https://careers.brillio.com/job-listing/' }), null);
  assert.equal(brillio.detect(null), null);
});

test('normalizes a card: decoded en-dash title, tidy location, job URL from the id', () => {
  assert.deepEqual(parseBrillioListing(page([card(101)]), 'Acme'), [{
    title: 'Engineer – R101',
    url: 'https://careers.brillio.com/job-details?job-id=101',
    company: 'Acme',
    location: 'Springfield, India',
  }]);
});

test('drops cards without a title, without an id, or off-host; keeps the rest', () => {
  const jobs = parseBrillioListing(page([
    card(1, { title: '  ' }),
    card(2, { href: 'https://careers.brillio.com/job-details' }),
    card(3, { href: 'https://evil.example/job-details?job-id=3' }),
    card(4),
  ]), 'Acme');
  assert.deepEqual(jobs.map(j => j.url), ['https://careers.brillio.com/job-details?job-id=4']);
});

test('empty body or an empty board is []; unrecognised markup throws', () => {
  assert.deepEqual(parseBrillioListing('', 'Acme'), []);
  assert.deepEqual(parseBrillioListing(null, 'Acme'), []);
  assert.deepEqual(parseBrillioListing(page([]), 'Acme'), []);
  assert.throws(() => parseBrillioListing('<html>Access denied</html>', 'Acme'), /brillio: listing markup not found/);
});

test('fetch walks /page/N/ until an empty page, with redirect:error, no repeats', async () => {
  const ctx = mockCtx([page([card(1), card(2)]), page([card(2), card(3)]), page([])]);
  const jobs = await brillio.fetch({ name: 'Acme', provider: 'brillio' }, ctx);
  assert.deepEqual(jobs.map(j => j.url.split('=').pop()), ['1', '2', '3']);
  assert.equal(jobs[0].company, 'Acme');
  assert.deepEqual(ctx.calls.map(c => c.url), [
    'https://careers.brillio.com/job-listing/',
    'https://careers.brillio.com/job-listing/page/2/',
    'https://careers.brillio.com/job-listing/page/3/',
  ]);
  assert.ok(ctx.calls.every(c => c.opts.redirect === 'error'));
});

test('an empty board returns []; a repeated page ends the walk', async () => {
  assert.deepEqual(await brillio.fetch({ name: 'Acme' }, mockCtx([page([])])), []);
  const ctx = mockCtx([page([card(1)]), page([card(1)])]);
  assert.equal((await brillio.fetch({}, ctx)).length, 1);
  assert.equal(ctx.calls.length, 2);
});

test('a later page failure keeps earlier jobs; a first-page failure propagates', async () => {
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  assert.equal((await brillio.fetch({}, mockCtx([page([card(1)]), boom]))).length, 1);
  await assert.rejects(brillio.fetch({}, mockCtx([boom])), e => e === boom);
});
