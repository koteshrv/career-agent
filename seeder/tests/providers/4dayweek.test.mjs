import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize4dwJob } from '../../sources/providers/4dayweek.mjs';

test('builds the canonical url and employer; drops locked stubs and expired rows', () => {
  const j = normalize4dwJob({ title: 'GPU Eng', slug: 'gpu-eng-at-civo-1', company_name: 'Civo', posted: 1791997222, work_arrangement: 'remote', locations: [] });
  assert.deepEqual([j.url, j.company, j.location, j.postedAt], ['https://4dayweek.io/job/gpu-eng-at-civo-1', 'Civo', 'Remote', 1791997222000]);
  assert.equal(normalize4dwJob({ title: 'Locked', slug: '', company_name: '', locked: true }), null);
  assert.equal(normalize4dwJob({ title: 'Old', slug: 'old', company_name: 'X', is_expired: true }), null);
});
