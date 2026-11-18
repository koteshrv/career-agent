import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import drdoRac, { parseRacNotices } from '../../sources/providers/drdo-rac.mjs';

const HTML = readFileSync(new URL('../fixtures/drdo-rac-index.html', import.meta.url), 'utf8');
const LIST = 'https://rac.gov.in/index.php?lang=en&id=0';
const ADVT_157 = 'https://rac.gov.in/download/advt_157.pdf';

function mockCtx(html = HTML) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url) => {
      calls.push(url);
      return html;
    },
  };
}

test('drdo-rac: id and detect', () => {
  assert.equal(drdoRac.id, 'drdo-rac');
  assert.ok(drdoRac.detect({ provider: 'drdo-rac' })?.url);
  assert.ok(drdoRac.detect({ careers_url: LIST })?.url);
  assert.ok(drdoRac.detect({ careers_url: 'https://rac.gov.in/' })?.url);
  assert.equal(drdoRac.detect({ careers_url: 'https://www.drdo.gov.in/drdo/en/offerings/vacancies' }), null);
  assert.equal(drdoRac.detect(null), null);
});

test('drdo-rac: reads only the ongoing section and its extended window', () => {
  const notices = parseRacNotices(HTML);
  assert.equal(notices.length, 1, 'advertisements 156, 152 and 154 are in the completed section');
  assert.equal(notices[0].name, 'Lateral Recruitment of Scientists');
  assert.equal(notices[0].number, '157');
  assert.equal(notices[0].url, ADVT_157);
  // The form closed 19 Jun 2026 and was extended to 30 Jun 2026.
  assert.equal(notices[0].closingAt, Date.UTC(2026, 5, 30));
});

test('drdo-rac: parse handles empty input and a page without the ongoing section', () => {
  assert.deepEqual(parseRacNotices(''), []);
  assert.deepEqual(parseRacNotices(null), []);
  assert.deepEqual(parseRacNotices('<section><h2>Recently Completed Advertisements</h2></section>'), []);
});

test('drdo-rac: duplicate cards in one page are kept once', () => {
  assert.equal(parseRacNotices(HTML + HTML).length, 1);
});

test('drdo-rac: nothing open on 18 Nov 2026 (the only advertisement closed 30 Jun 2026)', async () => {
  const ctx = mockCtx();
  const jobs = await drdoRac.fetch({ now: Date.UTC(2026, 10, 18, 6) }, ctx);
  assert.deepEqual(ctx.calls, [LIST], 'one listing request per run');
  assert.equal(jobs.length, 0);
});

test('drdo-rac: advertisement 157 is open through the extended date, then expires', async () => {
  const open = await drdoRac.fetch({ now: Date.UTC(2026, 5, 25) }, mockCtx());
  assert.equal(open.length, 1);
  const [job] = open;
  assert.equal(job.url, ADVT_157);
  assert.equal(job.title, 'Lateral Recruitment of Scientists (Advertisement No. 157)');
  assert.equal(job.company, 'Defence Research and Development Organisation (DRDO)');
  assert.equal(job.location, 'India');
  assert.equal(job.country_code, 'IN');
  assert.equal(job.closingAt, Date.UTC(2026, 5, 30));
  assert.ok(job.description.includes(`Official Advertisement: ${ADVT_157}`));

  const expired = await drdoRac.fetch({ now: Date.UTC(2026, 6, 2) }, mockCtx());
  assert.equal(expired.length, 0, 'gone after the extended date');
});
