import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ILLUSTRATION_JOBS } from '../src/lib/rankingIllustrationData.ts';

test('ILLUSTRATION_JOBS contains 10 jobs with valid indices and scores', () => {
  assert.equal(ILLUSTRATION_JOBS.length, 10);

  const initialIndices = ILLUSTRATION_JOBS.map((j) => j.initialIdx).sort((a, b) => a - b);
  assert.deepEqual(initialIndices, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

  const sortedIndices = ILLUSTRATION_JOBS.map((j) => j.sortedIdx).sort((a, b) => a - b);
  assert.deepEqual(sortedIndices, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test('ILLUSTRATION_JOBS sorts descending by score in sortedIdx order', () => {
  const sortedJobs = [...ILLUSTRATION_JOBS].sort((a, b) => a.sortedIdx - b.sortedIdx);

  for (let i = 0; i < sortedJobs.length - 1; i++) {
    assert.ok(
      sortedJobs[i].score >= sortedJobs[i + 1].score,
      `Job at sorted index ${i} (${sortedJobs[i].score}) should be >= job at ${i + 1} (${sortedJobs[i + 1].score})`
    );
  }

  // Top 3 jobs are >= 88 and rose from the unranked pool (initialIdx >= 4)
  const top3 = sortedJobs.slice(0, 3);
  for (const job of top3) {
    assert.ok(job.score >= 88, `Top job ${job.title} should have score >= 88`);
    assert.ok(job.initialIdx >= 4, `Top job ${job.title} was buried below cutoff in initial feed`);
  }
});

test('Top 1,000 initial slice contains moderate matches and methodology-honest scores', () => {
  const initialSlice = [...ILLUSTRATION_JOBS]
    .filter((j) => j.initialIdx < 4)
    .sort((a, b) => a.initialIdx - b.initialIdx);

  assert.equal(initialSlice.length, 4);
  const avg = initialSlice.reduce((acc, j) => acc + j.score, 0) / initialSlice.length;
  // Per Methodology test: default view top 50 averaged ~84
  assert.ok(avg >= 75 && avg <= 85, `Initial slice average should be ~78-84, was ${avg}`);

  // Exactly one item is labeled AI reviewed, others are deterministic estimates
  const aiJobs = ILLUSTRATION_JOBS.filter((j) => j.type === 'ai');
  assert.equal(aiJobs.length, 1);
  assert.equal(aiJobs[0].score, 92);
  assert.equal(aiJobs[0].sortedIdx, 1);
});
