import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { jobKey, parseBackendUrl } = require('../chrome-extension/lib.js');

test('jobKey: stable ids from LinkedIn and Naukri job URLs', () => {
  const li = { id: 'linkedin:4012345678', url: 'https://www.linkedin.com/jobs/view/4012345678/' };
  assert.deepEqual(jobKey('https://www.linkedin.com/jobs/view/4012345678/?trk=abc'), li);
  assert.deepEqual(jobKey('https://www.linkedin.com/jobs/view/backend-engineer-at-acme-4012345678'), li);
  assert.deepEqual(jobKey('https://www.linkedin.com/jobs/search/?currentJobId=4012345678&keywords=x'), li);
  assert.deepEqual(jobKey('https://www.naukri.com/job-listings-sde-2-acme-bengaluru-3-to-5-years-160925500123?src=jobsearchDesk'),
    { id: 'naukri:160925500123', url: 'https://www.naukri.com/job-listings-sde-2-acme-bengaluru-3-to-5-years-160925500123' });
});

test('jobKey: no id means no key (nothing gets queued)', () => {
  assert.equal(jobKey('https://www.linkedin.com/jobs/'), null);
  assert.equal(jobKey('https://www.linkedin.com/jobs/search/?currentJobId=abc'), null);
  assert.equal(jobKey('https://www.linkedin.com/feed/'), null);
  assert.equal(jobKey('https://www.naukri.com/job-listings-no-id-here'), null);
  assert.equal(jobKey('https://example.com/jobs/view/123'), null);
  assert.equal(jobKey('not a url'), null);
});

test('parseBackendUrl: local vs remote, and the plaintext warning', () => {
  assert.deepEqual(parseBackendUrl('http://127.0.0.1:8000/'),
    { base: 'http://127.0.0.1:8000', local: true, insecure: false, permission: 'http://127.0.0.1/*' });
  assert.equal(parseBackendUrl('http://localhost:8000').local, true);
  const lan = parseBackendUrl('http://192.168.1.5:8000');
  assert.equal(lan.local, false);
  assert.equal(lan.insecure, true);
  assert.equal(lan.permission, 'http://192.168.1.5/*');
  const remote = parseBackendUrl(' https://ca.example.com/base/ ');
  assert.equal(remote.base, 'https://ca.example.com/base');
  assert.equal(remote.insecure, false);
  assert.throws(() => parseBackendUrl('ftp://x'));
  assert.throws(() => parseBackendUrl('127.0.0.1:8000'));
});

test('manifest: no broad host access, no auto-scrape leftovers', () => {
  const m = JSON.parse(readFileSync(new URL('../chrome-extension/manifest.json', import.meta.url)));
  assert.deepEqual(m.permissions, ['storage']);
  assert.deepEqual(m.host_permissions, ['http://localhost/*', 'http://127.0.0.1/*']);
  assert.equal(m.web_accessible_resources, undefined);
  assert.ok(m.content_scripts[0].matches.every((p) => p.includes('/jobs/') || p.includes('/job-listings-')));
  const src = readFileSync(new URL('../chrome-extension/content_script.js', import.meta.url), 'utf8');
  assert.ok(!/AUTO_SCRAPE|setInterval|innerHTML|fonts\.googleapis|fetch\(/.test(src));
});
