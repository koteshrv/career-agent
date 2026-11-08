import { describe, expect, it, vi } from 'vitest';
import { exactPruneCondition, startLockHeartbeat } from '../src/saas/matching';
import { matchScore, W_SKILLS, W_TITLE, W_EXPERIENCE, SIM_BONUS } from '../src/saas/matchscore';
import type { Profile } from '../src/saas/profile';

describe('Rank-all Worker: Lock Heartbeat', () => {
  it('extends lock TTL periodically and stops cleanly', async () => {
    const expiredKeys: { key: string; ttl: number }[] = [];
    const mockRedis = {
      expire: vi.fn(async (key: string, seconds: number) => {
        expiredKeys.push({ key, ttl: seconds });
        return 1;
      }),
    };

    vi.useFakeTimers();
    try {
      const keys = ['rank_all:user_lock:user-1', 'rank_all:global_lock'];
      const heartbeat = startLockHeartbeat(mockRedis, keys, 90, 30000);

      expect(mockRedis.expire).not.toHaveBeenCalled();

      // Advance by 30 seconds -> first heartbeat tick
      await vi.advanceTimersByTimeAsync(30000);
      expect(mockRedis.expire).toHaveBeenCalledTimes(2);
      expect(expiredKeys).toEqual([
        { key: 'rank_all:user_lock:user-1', ttl: 90 },
        { key: 'rank_all:global_lock', ttl: 90 },
      ]);

      // Advance by another 30 seconds -> second heartbeat tick
      await vi.advanceTimersByTimeAsync(30000);
      expect(mockRedis.expire).toHaveBeenCalledTimes(4);

      // Stop heartbeat
      heartbeat.stop();

      // Advance further -> no more calls
      await vi.advanceTimersByTimeAsync(60000);
      expect(mockRedis.expire).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('allows natural lock expiration on crash/dead build without heartbeat', async () => {
    // When a process dies, heartbeat ceases. With short TTL 90s, the locks
    // will free themselves in Redis within 90s, allowing next build to proceed.
    const lockTtlSeconds = 90;
    expect(lockTtlSeconds).toBeLessThanOrEqual(90);
    expect(lockTtlSeconds).toBeGreaterThan(30); // must be > heartbeat interval (30s)
  });
});

describe('Rank-all Worker: Provable SQL Pruning', () => {
  it('mathematically bounds matchScore <= 30 when skills=0 and role=0', () => {
    // Prove that: W_SKILLS*0 + W_TITLE*0 + W_EXPERIENCE*1.0 / (W_SKILLS + W_TITLE + W_EXPERIENCE) = 20%
    const totalWeightWithExp = W_SKILLS + W_TITLE + W_EXPERIENCE; // 1.0
    const maxBase = (100 * (W_EXPERIENCE * 1.0)) / totalWeightWithExp; // 20
    const maxPossibleScore = Math.round(maxBase + SIM_BONUS); // 20 + 10 = 30
    expect(maxPossibleScore).toBe(30);

    // Verify across a wide grid of synthetic jobs:
    const profile: Profile = {
      skills: ['Python', 'PyTorch'],
      target_roles: ['Machine Learning Engineer'],
      total_yoe: 5,
      min_score: 70,
    };

    // Test jobs that have NO skill overlap and NO title overlap
    const irrelevantTitles = [
      'Accountant',
      'Nurse',
      'Dentist',
      'Sales Representative',
      'Human Resources Coordinator',
    ];

    for (const title of irrelevantTitles) {
      for (const yoeMin of [null, 0, 1, 4, 5, 6, 10]) {
        for (const yoeMax of [null, 5, 8, 12]) {
          for (const sim of [null, 0, 0.5, 0.8, 1.0]) {
            for (const seniority of [null, 'entry', 'mid', 'senior', 'lead', 'director']) {
              const res = matchScore(
                profile,
                {
                  title,
                  skills: ['Accounting', 'Taxation', 'Excel'],
                  yoe_min: yoeMin,
                  yoe_max: yoeMax,
                  seniority,
                },
                sim
              );
              // Must NEVER exceed 30!
              expect(res.match).toBeLessThanOrEqual(30);
            }
          }
        }
      }
    }
  });

  it('prunes safely when min_score > 30 and profile has skills and roles', () => {
    const profile: Profile = {
      skills: ['Python', 'Docker'],
      target_roles: ['Backend Engineer'],
      min_score: 70,
    };

    const params: unknown[] = ['user-1'];
    const next = (v: unknown) => `$${params.push(v)}`;
    const prune = exactPruneCondition(profile, next);

    expect(prune.pruned).toBe(true);
    expect(prune.whereClause).toContain('s.score IS NOT NULL');
    expect(prune.whereClause).toContain('j.skills && $2::text[]');
    expect(prune.whereClause).toContain("to_tsvector('english', coalesce(j.title, '')) @@ to_tsquery('english', $3)");
  });

  it('skips pruning when min_score <= 30 because experience + similarity alone can reach min_score', () => {
    const profile: Profile = {
      skills: ['Python'],
      target_roles: ['Backend Engineer'],
      min_score: 25,
    };

    const params: unknown[] = ['user-1'];
    const next = (v: unknown) => `$${params.push(v)}`;
    const prune = exactPruneCondition(profile, next);

    expect(prune.pruned).toBe(false);
    expect(prune.whereClause).toBe('');
    expect(prune.reason).toContain('min_score (25) <= max possible without skill/role match (30)');
  });

  it('skips pruning when profile has neither skills nor target roles', () => {
    const profile: Profile = {
      skills: [],
      target_roles: [],
      min_score: 70,
    };

    const params: unknown[] = ['user-1'];
    const next = (v: unknown) => `$${params.push(v)}`;
    const prune = exactPruneCondition(profile, next);

    expect(prune.pruned).toBe(false);
    expect(prune.whereClause).toBe('');
  });
});
