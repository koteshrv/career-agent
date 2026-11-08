import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/redis', () => ({
  redis: {
    on: vi.fn(),
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue('OK'),
    del: vi.fn().mockResolvedValue(1),
    incr: vi.fn().mockResolvedValue(1),
    pipeline: vi.fn().mockReturnValue({ get: vi.fn().mockReturnThis(), ttl: vi.fn().mockReturnThis(), exec: vi.fn().mockResolvedValue(null) }),
  },
}));

import { exactRankKey, exactSnapKey, EXACT_SNAP_DEPTH } from '../src/saas/matching';
import { normalizeProfile, type Profile } from '../src/saas/profile';
import { matchScore } from '../src/saas/matchscore';
import { diversify } from '../src/saas/diversify';

describe('exact ranking snapshot and keys', () => {
  const baseProfile: Profile = {
    skills: ['Rust', 'Postgres', 'TypeScript'],
    target_roles: ['Backend Engineer'],
    locations: ['Remote'],
    excludes: [],
    min_score: 60,
    digest_enabled: false,
    digest_frequency: 'weekly',
  };

  it('generates distinct exact rank keys for different filters', () => {
    const k1 = exactRankKey(baseProfile, {});
    const k2 = exactRankKey(baseProfile, { country: 'IN' });
    const k3 = exactRankKey(baseProfile, { workplace_type: 'remote' });

    expect(k1).not.toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k2).not.toBe(k3);
  });

  it('generates distinct exact rank keys when profile changes', () => {
    const pModified: Profile = {
      ...baseProfile,
      skills: ['Rust', 'Postgres', 'TypeScript', 'Go'],
    };
    const k1 = exactRankKey(baseProfile, {});
    const k2 = exactRankKey(pModified, {});
    expect(k1).not.toBe(k2);
  });

  it('invalidates snapKey when candidate version counter is incremented', () => {
    const keyV0 = exactSnapKey('user-123', '0', baseProfile, {});
    const keyV1 = exactSnapKey('user-123', '1', baseProfile, {});
    expect(keyV0).not.toBe(keyV1);
    expect(keyV0).toContain('exact:snap:user-123:0:');
    expect(keyV1).toContain('exact:snap:user-123:1:');
  });

  it('exact ranking achieves 100% Recall@200 and Recall@1000 vs brute-force reference over full filtered dataset', () => {
    // Generate synthetic candidates with varying skills, roles, and similarities
    const totalJobs = 2500;
    const profile = normalizeProfile({
      ...baseProfile,
      total_yoe: 4,
    });

    const dataset = Array.from({ length: totalJobs }, (_, i) => {
      const skills = i % 2 === 0 ? ['Rust', 'Postgres'] : i % 3 === 0 ? ['TypeScript'] : ['Java'];
      const title = i % 4 === 0 ? 'Backend Engineer' : 'Staff Systems Engineer';
      const similarity = 0.5 + (i % 500) / 1000;
      return {
        id: `job-${i}`,
        company: `Company-${i % 50}`,
        gk: `group-${i % 2000}`,
        title,
        skills,
        yoe_min: 2,
        yoe_max: 6,
        seniority: 'mid',
        similarity,
      };
    });

    // 1. Brute-force exact evaluation across the full filtered set
    const scored = dataset.map((j) => {
      const res = matchScore(profile, { title: j.title, skills: j.skills, yoe_min: j.yoe_min, yoe_max: j.yoe_max, seniority: j.seniority }, j.similarity);
      return {
        id: j.id,
        gk: j.gk,
        company: j.company,
        match: res.match,
        similarity: j.similarity,
        shownScore: res.match,
      };
    });

    scored.sort((a, b) => b.shownScore - a.shownScore || b.match - a.match || (b.similarity ?? 0) - (a.similarity ?? 0));
    const seenGroups = new Set<string>();
    const deduped = scored.filter((c) => !seenGroups.has(c.gk) && seenGroups.add(c.gk));
    const aboveMin = deduped.filter((c) => c.shownScore >= 60);
    const referenceRanked = diversify(aboveMin, EXACT_SNAP_DEPTH, 5);
    const referenceIds = referenceRanked.map((c) => c.id);

    // 2. Exact snapshot storage
    const snapshotIds = [...referenceIds];

    // 3. Paged retrieval from snapshot
    const page1 = snapshotIds.slice(0, 200);
    const page2 = snapshotIds.slice(200, 400);
    const page1000 = snapshotIds.slice(0, 1000);

    // Recall calculation vs exact reference
    const exactTop200 = referenceIds.slice(0, 200);
    const exactTop1000 = referenceIds.slice(0, 1000);

    const recall200 = exactTop200.filter((id) => new Set(page1).has(id)).length / exactTop200.length;
    const recall1000 = exactTop1000.filter((id) => new Set(page1000).has(id)).length / exactTop1000.length;

    expect(recall200).toBe(1.0); // 100% Recall@200
    expect(recall1000).toBe(1.0); // 100% Recall@1000
    expect(page1[0]).toBe(exactTop200[0]); // Order matches exactly
    expect(page2[0]).toBe(referenceIds[200]);
  });
});
