import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalizeJobUrl, computeJobFingerprint } from '../src/app';

// The same file lives in career-agent-seeder and career-agent; all three
// implementations must agree on every vector.
const { vectors } = JSON.parse(readFileSync(join(__dirname, 'fingerprint-vectors.json'), 'utf8')) as {
  vectors: { input: string; canonical: string; fingerprint: string }[];
};

describe('job fingerprint (shared vectors)', () => {
  it('has the full vector set', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(20);
  });
  it.each(vectors)('$input', ({ input, canonical, fingerprint }) => {
    expect(canonicalizeJobUrl(input)).toBe(canonical);
    expect(computeJobFingerprint(input)).toBe(fingerprint);
  });
});
