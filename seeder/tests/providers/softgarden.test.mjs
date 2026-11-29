import test from 'node:test';
import assert from 'node:assert/strict';
import softgarden, { parseWidget, parseSoftgardenDate, resolveWidgetUrl } from '../../sources/providers/softgarden.mjs';

const W = 'https://acme.softgarden.io/de/widgets/jobs';
const HTML = `<div class="matchElement" id="job_id_77"><div class="matchValue date">04.07.26</div>
<div class="matchValue title"><a href="../../job/77/Dev-m-w-d?jobDbPVId=1&amp;l=de">Dev &amp; Ops</a></div>
<div class="matchValue ProjectGeoLocationCity"><span class="location-view-item">Berlin</span><span class="location-view-item">Pune</span></div></div>
<div class="matchElement" id="job_id_77"><a href="../../job/77/dup">dup</a></div>
<div class="matchElement" id="job_id_78"><div class="matchValue title">no link</div></div>`;

test('resolveWidgetUrl only accepts *.softgarden.io', () => {
  assert.equal(resolveWidgetUrl({ careers_url: 'https://acme.softgarden.io/en/' }), 'https://acme.softgarden.io/en/widgets/jobs');
  assert.equal(resolveWidgetUrl({ api: W }), W);
  assert.equal(resolveWidgetUrl({ careers_url: 'https://acme.softgarden.io.evil.example/' }), null);
});

test('dates: de dotted D.M.YY and en slashed M/D/YY; junk is undefined', () => {
  assert.equal(parseSoftgardenDate('04.07.26'), Date.UTC(2026, 6, 4));
  assert.equal(parseSoftgardenDate('7/4/26'), Date.UTC(2026, 6, 4));
  assert.equal(parseSoftgardenDate('soon'), undefined);
});

test('parses widget rows, resolves relative hrefs, de-dupes, skips link-less rows', () => {
  const rows = parseWidget(HTML, W);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    id: '77', title: 'Dev & Ops', url: 'https://acme.softgarden.io/job/77/Dev-m-w-d?jobDbPVId=1&l=de',
    location: 'Berlin / Pune', postedAt: Date.UTC(2026, 6, 4),
  });
});

test('fetch maps rows to jobs', async () => {
  const jobs = await softgarden.fetch({ name: 'Acme', careers_url: W }, { fetchText: async () => HTML });
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(jobs.length, 1);
});
