import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import hal, { parseHalList, parseHalDetail } from '../../sources/providers/hal.mjs';

// Real API responses trimmed from hal-india.co.in (2026-10-18).
const LIST = JSON.parse(readFileSync(new URL('../fixtures/hal-career.json', import.meta.url), 'utf8'));
const DETAIL = JSON.parse(readFileSync(new URL('../fixtures/hal-career-detail.json', import.meta.url), 'utf8'));
const NOW = Date.UTC(2026, 9, 15, 6);

// A fictional tech notice alongside the real (non-tech / results) ones.
const withTech = () => ({ ...LIST, career: [...LIST.career, { id: '2001', division: 'Avionics Division, Hyderabad', title: 'Recruitment of Engineers (Electronics &amp; Software) on Tenure Basis', floated_date: '10-10-2026', activeupto: '30-10-2026' }] });

function ctxFrom(replies) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      const r = typeof replies === 'function' ? replies(url, opts) : replies.shift();
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

test('id and explicit-only detect', () => {
  assert.equal(hal.id, 'hal');
  assert.ok(hal.detect({ provider: 'hal' })?.url);
  assert.equal(hal.detect({ careers_url: 'https://hal-india.co.in/career' }), null);
});

test('list: fields, day-first dates; empty → []; wrong shape → throw', () => {
  const list = parseHalList(LIST);
  assert.equal(list.length, 4);
  assert.deepEqual(list[0], { id: '1015', division: 'CHRC-Talent Acquisition Vertical', title: 'Engagement of Junior Executives on Short Term Basis', postedAt: Date.UTC(2026, 9, 7), closingAt: Date.UTC(2026, 9, 17) });
  assert.deepEqual(parseHalList({}), []);
  assert.deepEqual(parseHalList(null), []);
  assert.deepEqual(parseHalList({ career: null }), []);
  assert.throws(() => parseHalList({ posts: [] }), /no "career" key \(got posts\)/);
  assert.throws(() => parseHalList({ career: 'x' }), /not an array/);
});

test('detail: English PDF over the Hindi one, URL-encoded; job_url fallback; nothing → null', () => {
  const d = parseHalDetail(DETAIL);
  assert.equal(d.url, 'https://hal-india.co.in/backend//wp-content/uploads/career/Detailed%20Advt%20JESTB%2007-10-2026_1791362564.pdf');
  assert.equal(d.description, 'Engagement of Junior Executives on Short Term Basis');
  assert.equal(parseHalDetail({ career: [{ job_url: 'https://apply.example/x', file: { file: [{ filename: 'https://evil.example/a.pdf' }] } }] }).url, 'https://apply.example/x');
  assert.equal(parseHalDetail({ career: [{ job_url: 'javascript:alert(1)' }] }), null);
  assert.equal(parseHalDetail({}), null);
});

test('fetch: drops results notices, filters tech BEFORE detail calls, POSTs with redirect:error', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const ctx = ctxFrom((url) => (url.includes('career_detail') ? DETAIL : withTech()));
  const jobs = await hal.fetch({ name: 'Acme' }, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Recruitment of Engineers (Electronics & Software) on Tenure Basis');
  assert.equal(jobs[0].location, 'Hyderabad');
  assert.equal(jobs[0].postedAt, Date.UTC(2026, 9, 10));
  assert.equal(jobs[0].closingAt, Date.UTC(2026, 9, 30));
  assert.equal(ctx.calls.length, 2); // list + one detail: non-tech notices cost nothing
  assert.match(ctx.calls[1].opts.body, /(^|&)id=2001(&|$)/);
  for (const c of ctx.calls) {
    assert.equal(c.opts.redirect, 'error');
    assert.equal(c.opts.method, 'POST');
  }
});

test('fetch: all_posts keeps non-tech openings but never results/shortlists', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const ctx = ctxFrom((url) => (url.includes('career_detail') ? DETAIL : withTech()));
  const jobs = await hal.fetch({ name: 'Acme', all_posts: true }, ctx);
  // Junior Executives, Visiting Consultant, the fictional Engineers notice; not the
  // "provisional offer" or "list of qualified candidates" notices.
  assert.equal(jobs.length, 3);
});

test('fetch: a failed detail drops that notice in a scan, propagates in a probe', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  assert.deepEqual(await hal.fetch({ name: 'Acme' }, ctxFrom((url) => (url.includes('career_detail') ? err : withTech()))), []);
  const probe = ctxFrom((url) => (url.includes('career_detail') ? err : withTech()));
  probe.maxPages = 1;
  await assert.rejects(hal.fetch({ name: 'Acme', all_posts: true }, probe), (e) => e === err);
  assert.equal(probe.calls.length, 2);
});
