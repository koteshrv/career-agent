import test from 'node:test';
import assert from 'node:assert/strict';
import kpit, { parseKpitListing } from '../../sources/providers/kpit.mjs';

const card = (id, { title = `Engineer ${id}`, location = 'Springfield', href } = {}) => `
  <div class="f-col job-div">
    <div class="search_job_box grid_view_search">
      <div class="search_left_data">
        <h3>${title}</h3>
        <div class="small_breadcum">
          <span class="job-loaction">${location}</span>
          <span class="job-time"> Full Time</span>
          <span class="job-exp"> Exp 5-10 years</span>
        </div>
      </div>
      <p class="skills-txt">testing, widgets</p>
      <a class="apply-btn job-apply talentojo-button" id="apply-job-kpit" href="${href ?? `https://talentojo.kpit.com/tojo/app/job-apply/#/Career%20Portal/${id}`}" target="_blank">Apply</a>
    </div>
  </div>`;
const page = (cards) => `<html><body><div class="job-data-div"><div class="job-list-div"><div class="f-row">${cards.join('')}</div></div></div></body></html>`;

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
  assert.equal(kpit.id, 'kpit');
  assert.ok(kpit.detect({ provider: 'kpit' })?.url);
  assert.equal(kpit.detect({ careers_url: 'https://www.kpit.com/job-listing/' }), null);
  assert.equal(kpit.detect(null), null);
});

test('normalizes a card: decoded title, spaced multi-city location, apply URL from the id', () => {
  const jobs = parseKpitListing(page([card(101, { title: 'Accounts &amp; Taxation Lead', location: 'Springfield,Shelbyville' })]), 'Acme');
  assert.deepEqual(jobs, [{
    title: 'Accounts & Taxation Lead',
    url: 'https://talentojo.kpit.com/tojo/app/job-apply/#/Career%20Portal/101',
    company: 'Acme',
    location: 'Springfield, Shelbyville',
  }]);
});

test('drops cards without a title, without an id, off-host, or repeated; keeps the rest', () => {
  const jobs = parseKpitListing(page([
    card(1, { title: '  ' }),
    card(2, { href: 'https://talentojo.kpit.com/tojo/app/job-apply/' }),
    card(3, { href: 'https://evil.example/tojo/app/job-apply/#/Career%20Portal/3' }),
    card(4),
    card(4),
  ]), 'Acme');
  assert.deepEqual(jobs.map(j => j.url), ['https://talentojo.kpit.com/tojo/app/job-apply/#/Career%20Portal/4']);
});

test('empty body or an empty board is []; unrecognised markup throws', () => {
  assert.deepEqual(parseKpitListing('', 'Acme'), []);
  assert.deepEqual(parseKpitListing(null, 'Acme'), []);
  assert.deepEqual(parseKpitListing(page([]), 'Acme'), []);
  assert.throws(() => parseKpitListing('<html><body>Access denied</body></html>', 'Acme'), /kpit: listing markup not found/);
});

test('fetch makes one show_all request with redirect:error and names jobs after the entry', async () => {
  const ctx = mockCtx([page([card(1), card(2)])]);
  const jobs = await kpit.fetch({ name: 'Acme', provider: 'kpit' }, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(ctx.calls.length, 1);
  assert.match(ctx.calls[0].url, /show_all=1/);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('a fetch rejection propagates unwrapped', async () => {
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(kpit.fetch({ name: 'Acme' }, mockCtx([boom])), e => e === boom);
});
