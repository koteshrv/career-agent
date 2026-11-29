import test from 'node:test';
import assert from 'node:assert/strict';
import {
  urlHash,
  extractPostsCount,
  extractDeadlineFromText,
  MAX_PDF_SIZE_BYTES,
  DEFAULT_USER_AGENT,
} from '../../sources/providers/_pdf-notice-helper.mjs';

test('pdf-notice-helper: urlHash creates deterministic sha256', () => {
  const h1 = urlHash('https://example.com/notice.pdf');
  const h2 = urlHash('https://example.com/notice.pdf');
  const h3 = urlHash('https://example.com/other.pdf');
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.equal(h1.length, 64);
});

test('pdf-notice-helper: extractPostsCount extracts counts accurately', () => {
  assert.equal(extractPostsCount('Recruitment for 120 Posts of Junior Engineer'), 120);
  assert.equal(extractPostsCount('Notice for 25 vacancies in IT'), 25);
  assert.equal(extractPostsCount('ENGAGEMENT OF 50 SPECIALIST CADRE OFFICERS ON CONTRACT'), 50);
  assert.equal(extractPostsCount('General Notification', 'Total Vacancies: 4500 across participating banks'), 4500);
  assert.equal(extractPostsCount('General Notification', 'No. of Posts : 15'), 15);
  assert.equal(extractPostsCount('Exam admit card download'), undefined);
});

test('pdf-notice-helper: extractDeadlineFromText parses Indian formatted dates', () => {
  assert.equal(extractDeadlineFromText('Last Date of application: 30-11-2026.'), Date.UTC(2026, 10, 30));
  assert.equal(extractDeadlineFromText('Closing date for submission: 25.11.2026'), Date.UTC(2026, 10, 25));
  assert.equal(extractDeadlineFromText('No date mentioned in this paragraph'), undefined);
});

test('pdf-notice-helper: constants are configured correctly', () => {
  assert.equal(MAX_PDF_SIZE_BYTES, 15 * 1024 * 1024);
  assert.match(DEFAULT_USER_AGENT, /career-agent\/1\.0/);
});
