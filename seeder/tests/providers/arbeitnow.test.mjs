import test from 'node:test';
import assert from 'node:assert/strict';
import arbeitnow, { normalizeArbeitnowJob } from '../../sources/providers/arbeitnow.mjs';

const row = (n, over = {}) => ({
  title: `Backend Engineer ${n}`,
  url: `https://www.arbeitnow.com/jobs/acme/backend-engineer-${n}`,
  company_name: 'Acme GmbH',
  location: 'Berlin',
  remote: false,
  created_at: 1760000000,
  ...over,
});

function mockCtx(pages) {
  const calls = [];
  return {
    calls,
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      const n = Number(new URL(url).searchParams.get('page'));
      const p = pages[n - 1];
      if (p instanceof Error) throw p;
      return p;
    },
  };
}

test('normalizeArbeitnowJob maps fields, converts created_at to ms, host-locks url', () => {
  assert.deepEqual(normalizeArbeitnowJob(row(1)), {
    title: 'Backend Engineer 1',
    url: 'https://www.arbeitnow.com/jobs/acme/backend-engineer-1',
    company: 'Acme GmbH',
    location: 'Berlin',
    postedAt: 1760000000000,
  });
  assert.equal(normalizeArbeitnowJob(row(2, { location: 'Berlin', remote: true })).location, 'Berlin, Remote');
  assert.equal(normalizeArbeitnowJob(row(3, { company_name: '' }), 'Arbeitnow Board').company, 'Arbeitnow Board');
  for (const bad of [null, {}, row(4, { title: ' ' }), row(5, { url: 'https://evil.example/x' }), row(6, { url: 'http://www.arbeitnow.com/x' }), row(7, { url: 'nope' })]) {
    assert.equal(normalizeArbeitnowJob(bad), null);
  }
});

test('fetch pages with redirect:error until a short page; jobs keep their own company', async () => {
  const full = { data: Array.from({ length: 100 }, (_, i) => row(i)) };
  const short = { data: [row(999, { company_name: 'Globex' })] };
  const ctx = mockCtx([full, short, { data: [row(1000)] }]);
  const jobs = await arbeitnow.fetch({ name: 'Arbeitnow Board', max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 2); // short page 2 stops the walk
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
  assert.equal(jobs.length, 101);
  assert.equal(jobs.at(-1).company, 'Globex');
});

test('bad shape throws; default page cap is 3', async () => {
  await assert.rejects(arbeitnow.fetch({}, mockCtx([{ nope: true }])), /unexpected API response/);
  const full = { data: Array.from({ length: 100 }, (_, i) => row(i)) };
  const ctx = mockCtx([full, full, full, full, full]);
  await arbeitnow.fetch({}, ctx);
  assert.equal(ctx.calls.length, 3);
});

test('inline JD html is stripped into description', () => {
  const j = normalizeArbeitnowJob(row(1, { description: '<p>Kubernetes &amp; <b>Go</b></p>' }));
  assert.equal(j.description, 'Kubernetes & Go');
  assert.equal('description' in normalizeArbeitnowJob(row(2)), false);
});
