import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import neysa, { parseNeysaPage } from '../../sources/providers/neysa.mjs';

const HTML = readFileSync(new URL('../fixtures/neysa-job-openings.html', import.meta.url), 'utf8');

test('neysa parses job cards', () => {
  const jobs = parseNeysaPage(HTML, 'Neysa');
  assert.equal(jobs.length, 4);
  assert.deepEqual(jobs[0], { title: 'Threat Detection Engineer', url: 'https://neysa.ai/careers/job-openings/?job_id=51661', company: 'Neysa', location: 'Chennai', department: 'Cybersecurity' });
  assert.equal(new Set(jobs.map((j) => j.url)).size, 4);
});
test('neysa fails on changed layout and detects explicitly', () => {
  assert.throws(() => parseNeysaPage('<html>blocked</html>', 'N'));
  assert.ok(neysa.detect({ provider: 'neysa' }));
  assert.equal(neysa.detect({}), null);
});
