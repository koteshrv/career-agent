import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractSectorFacetCounts,
  extractSectorLandingStats,
  sectorLabel,
} from '../src/lib/sectorApi.ts';
import { jobsParams, pageFilters } from '../src/lib/jobQuery.ts';

test('sectorLabel returns human labels for known sectors and formats unlisted slugs', () => {
  assert.equal(sectorLabel('government'), 'Government');
  assert.equal(sectorLabel('banking'), 'Banking');
  assert.equal(sectorLabel('defense_aerospace'), 'Defense aerospace');
  assert.equal(sectorLabel('healthcare'), 'Healthcare');
});

test('extractSectorFacetCounts extracts per-sector facet counts from primary and fallback fields', () => {
  // Primary field: facets.sector
  const res1 = extractSectorFacetCounts({
    sector: [
      { key: 'government', count: 42 },
      { key: 'banking', count: 18 },
    ],
  });
  assert.deepEqual(res1, [
    { key: 'government', count: 42 },
    { key: 'banking', count: 18 },
  ]);

  // Fallback field: facets.by_sector
  const res2 = extractSectorFacetCounts({
    by_sector: [{ key: 'government', count: 5 }],
  });
  assert.deepEqual(res2, [{ key: 'government', count: 5 }]);

  // Missing or empty facets degrade gracefully to empty array
  assert.deepEqual(extractSectorFacetCounts(null), []);
  assert.deepEqual(extractSectorFacetCounts(undefined), []);
  assert.deepEqual(extractSectorFacetCounts({}), []);
  assert.deepEqual(extractSectorFacetCounts({ sector: undefined }), []);
});

test('extractSectorLandingStats extracts counts from by_sector array', () => {
  const stats = extractSectorLandingStats({
    jobs: 1000,
    companies: 50,
    by_sector: [
      { key: 'government', count: 140 },
      { key: 'banking', count: 85 },
    ],
  });
  assert.equal(stats.government, 140);
  assert.equal(stats.banking, 85);
});

test('extractSectorLandingStats extracts counts from direct field names', () => {
  const stats = extractSectorLandingStats({
    jobs: 1000,
    government_jobs: 95,
    banking_jobs: 60,
  });
  assert.equal(stats.government, 95);
  assert.equal(stats.banking, 60);
});

test('extractSectorLandingStats extracts counts from sectors object', () => {
  const stats = extractSectorLandingStats({
    jobs: 1000,
    sectors: {
      government: 110,
      banking: 45,
    },
  });
  assert.equal(stats.government, 110);
  assert.equal(stats.banking, 45);
});

test('extractSectorLandingStats gracefully degrades when fields are missing', () => {
  assert.deepEqual(extractSectorLandingStats(null), {});
  assert.deepEqual(extractSectorLandingStats(undefined), {});
  assert.deepEqual(extractSectorLandingStats({ jobs: 500 }), {
    government: undefined,
    banking: undefined,
  });
});

test('pageFilters and jobsParams forward sector query param', () => {
  const sp = new URLSearchParams('sector=government,banking&workplace_type=remote');
  const f = pageFilters(sp);
  const p = jobsParams(f);
  assert.equal(p.get('sector'), 'government,banking');
  assert.equal(p.get('workplace_type'), 'remote');
});
