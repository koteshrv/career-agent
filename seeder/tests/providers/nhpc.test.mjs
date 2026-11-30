import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import nhpc, { parseNhpcNotices } from '../../sources/providers/nhpc.mjs';

const HTML = readFileSync(new URL('../fixtures/nhpc-welcome-job.html', import.meta.url), 'utf8');
const TODAY = Date.UTC(2026, 10, 18); // fixture capture date

function mockCtx(html, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return html;
    },
    ...extra,
  };
}

test('nhpc: id and detect', () => {
  assert.equal(nhpc.id, 'nhpc');
  assert.ok(nhpc.detect({ provider: 'nhpc' })?.url);
  assert.ok(nhpc.detect({ careers_url: 'https://www.nhpcindia.com/welcome/job' })?.url);
  assert.equal(nhpc.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(nhpc.detect(null), null);
});

test('nhpc: parse keeps openings, drops selection lists, one notice per PDF', () => {
  const notices = parseNhpcNotices(HTML);
  assert.equal(notices.length, 5);
  assert.deepEqual(notices.map((n) => n.title), [
    'Notice for engagement of Industrial Trainee (CS)',
    'Notice for engagement of Industrial Trainee (CA/CMA)',
    'Walk-in Interview for Recruitment of 02 Nos Medical Officer on Fixed Tenure Basis',
    'Engagement of Consultant (Safety) on contract basis.',
    'Expression of Interest (EOI) for Empanelment of Arbitrators in NHPC Limited',
  ]);
  assert.equal(notices[0].postedAt, Date.UTC(2026, 10, 10));
  for (const n of notices) {
    assert.match(n.url, /^https:\/\/www\.nhpcindia\.com\/assests\/pzi_public\/job\/details_\d+_\d+\.pdf$/);
  }
  assert.equal(new Set(notices.map((n) => n.url)).size, notices.length);
});

test('nhpc: fetch emits IN jobs with stable ids and posted dates, using the injected now', async () => {
  const ctx = mockCtx(HTML, { now: TODAY });
  const jobs = await nhpc.fetch({}, ctx);
  assert.equal(jobs.length, 5);
  assert.deepEqual(ctx.calls.map((c) => c.url), ['https://www.nhpcindia.com/welcome/job']);
  const j = jobs[0];
  assert.equal(j.company, 'NHPC Limited');
  assert.equal(j.country_code, 'IN');
  assert.equal(j.location, 'India');
  assert.equal(j.closingAt, undefined);
  assert.equal(j.postedAt, Date.UTC(2026, 10, 10));
  assert.match(j.id, /^nhpc-[0-9a-f]{16}$/);
  assert.ok(j.description.includes('Official Notice (PDF): https://www.nhpcindia.com/'));
  const again = await nhpc.fetch({}, mockCtx(HTML, { now: TODAY }));
  assert.equal(again[0].id, j.id);
});

test('nhpc: expiry, no closing date -> open while listed, closed 6 months after posted date', async () => {
  const titles = async (now) => (await nhpc.fetch({}, mockCtx(HTML, { now }))).map((j) => j.title);
  assert.equal((await titles(TODAY)).length, 5);
  // The 2026-09-03 EOI passes its 180-day cap on 2027-03-02; the 2026-10-27 consultant notice on 2027-04-25.
  assert.equal((await titles(Date.UTC(2027, 2, 10))).length, 4);
  assert.equal((await titles(Date.UTC(2027, 5, 1))).length, 0);
});

test('nhpc: max_notices caps the output', async () => {
  const jobs = await nhpc.fetch({ max_notices: 2 }, mockCtx(HTML, { now: TODAY }));
  assert.equal(jobs.length, 2);
});

test('nhpc: a PDF on a look-alike host is not kept', () => {
  const html = '<li class="list-group-item"><div class="col-md-7">Notice for engagement of Trainee</div><a href="https://evil-nhpcindia.com/a.pdf">pdf</a></li>';
  assert.equal(parseNhpcNotices(html).length, 0);
});
