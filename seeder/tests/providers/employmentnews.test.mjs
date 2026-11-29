import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import employmentnews, { parseEmploymentNewsList } from '../../sources/providers/employmentnews.mjs';

const HTML = readFileSync(new URL('../fixtures/employmentnews-webadvt.html', import.meta.url), 'utf8');

function mockCtx(html) {
  const calls = [];
  return {
    calls,
    maxPages: 1, // Probe mode
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return html;
    },
  };
}

test('employmentnews: id and detect', () => {
  assert.equal(employmentnews.id, 'employmentnews');
  assert.ok(employmentnews.detect({ provider: 'employmentnews' })?.url);
  assert.ok(employmentnews.detect({ careers_url: 'https://employmentnews.gov.in/NewEmp/Home.aspx' })?.url);
  assert.equal(employmentnews.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(employmentnews.detect(null), null);
});

test('employmentnews: parse list extracts org, title, dates and PDF link', () => {
  const notices = parseEmploymentNewsList(HTML);
  assert.equal(notices.length, 4);

  const [n1, n2, n3, n4] = notices;
  assert.equal(n1.title, 'SAINIK SCHOOL NAGROTA, SAINIK SCHOOLS SOCIETY, MINISTRY OF DEFENCE');
  assert.equal(n1.org, 'MINISTRY OF DEFENCE');
  assert.equal(n1.pdfUrl, 'https://employmentnews.gov.in/writereaddata/021120269307053161.pdf');
  assert.equal(n1.postedAt, Date.UTC(2026, 9, 31));
  assert.equal(n1.closingAt, Date.UTC(2026, 10, 6));

  assert.equal(n2.org, 'MINISTRY OF TOURISM');
  assert.equal(n3.org, 'MINISTRY OF EDUCATION');
});

test('employmentnews: fetch returns normalized jobs with PDF links', async () => {
  const ctx = mockCtx(HTML);
  const jobs = await employmentnews.fetch({ max_notices: 2 }, ctx);

  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].company, 'MINISTRY OF DEFENCE');
  assert.match(jobs[0].url, /^https:\/\/employmentnews\.gov\.in\/writereaddata\/.+\.pdf$/);
  assert.equal(jobs[0].location, 'India');
  assert.ok(jobs[0].description.includes('Official Notice PDF:'));
});
