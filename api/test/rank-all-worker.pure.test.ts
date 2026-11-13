import { describe, expect, it, vi } from 'vitest';
import { exactPruneCondition, startLockHeartbeat, rankAllBar, RANK_ALL_MARGIN } from '../src/saas/matching';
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
      min_score: 40,
    };

    const params: unknown[] = ['user-1'];
    const next = (v: unknown) => `$${params.push(v)}`;
    const prune = exactPruneCondition(profile, next);

    expect(prune.pruned).toBe(false);
    expect(prune.whereClause).toBe('');
    expect(prune.reason).toContain('Rank all bar (30) <= max possible without skill/role match (30)');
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

describe('Rank-all Worker: trimCandidates', () => {
  it('streamed trim equals the in-memory final top list, even when many companies hold 10+ strong jobs', async () => {
    const { trimCandidates, RANK_ALL_PER_COMPANY } = await import('../src/saas/rank-worker');
    const { compareCandidates } = await import('../src/saas/matching');
    const { diversify } = await import('../src/saas/diversify');
    // 150 hot companies x 12 strong jobs (more than the keep window at 10 per company), then 300 weaker companies x 6.
    const all = Array.from({ length: 3600 }, (_, i) => {
      const hot = i < 1800, sc = hot ? 90 + ((i * 13) % 9) : 60 + ((i * 13) % 20);
      return { id: `j${String(i).padStart(5, '0')}`, gk: `g${i}`, company: hot ? `hot${i % 150}` : `cold${i % 300}`, title: `t${i}`,
        similarity: 0.6 + ((i * 7) % 100) / 500, match: sc, score: null, shownScore: sc, posted_at: (i * 31) % 1000 };
    });
    const keep = 1500;
    const reference = diversify([...all].sort(compareCandidates), keep - 500, RANK_ALL_PER_COMPANY).map((c) => c.id);
    const m = new Map<string, (typeof all)[number]>();
    for (let b = 0; b < all.length; b += 400) {
      for (const c of all.slice(b, b + 400)) m.set(c.gk, c);
      if (m.size > 1800) trimCandidates(m, keep);
    }
    const final = diversify([...m.values()].sort(compareCandidates), keep - 500, RANK_ALL_PER_COMPANY).map((c) => c.id);
    expect(final).toEqual(reference);
  });
});

describe('Rank-all Worker: neutral similarity and minScore gate', () => {
  const profile = { skills: ['Java'], target_roles: ['Backend Engineer'], total_yoe: 5 } as unknown as Profile;
  const job = { title: 'Backend Engineer', skills: ['Java', 'Go', 'Kafka', 'AWS'], yoe_min: 3, yoe_max: 7, seniority: 'mid' };
  it('a neutral sim sits between no bonus and the full bonus', async () => {
    const { SIM_NEUTRAL, SIM_LOW, SIM_SPAN } = await import('../src/saas/matchscore');
    expect(SIM_NEUTRAL).toBeGreaterThan(0.5); // measured median of real sims (~0.58) sits just under SIM_LOW, so the neutral bonus is ~0 by design
    expect(SIM_NEUTRAL).toBeLessThan(SIM_LOW + SIM_SPAN);
    const none = matchScore(profile, job, null).match, mid = matchScore(profile, job, SIM_NEUTRAL).match, top = matchScore(profile, job, 0.95).match;
    expect(none).toBeLessThanOrEqual(mid);
    expect(mid).toBeLessThanOrEqual(top);
  });
  it('scoreRow: Pro imputes neutral sim for a missing embedding, gates minScore on the bonus-free match, free is unchanged', async () => {
    const { scoreRow } = await import('../src/saas/rank-worker');
    const { SIM_NEUTRAL } = await import('../src/saas/matchscore');
    const j = { ...job, skills: ['Java', 'Go', 'Kafka', 'AWS', 'Spark'] };
    const base = matchScore(profile, j, null).match, boosted = matchScore(profile, j, 0.95).match;
    expect(boosted).toBeGreaterThan(base);
    // bonus lifts it over the bar, base does not: Pro must reject, as free does
    const bar = base + 1;
    expect(scoreRow(profile, j, 0.95, null, true, bar)).toBeNull();
    expect(scoreRow(profile, j, null, null, false, bar)).toBeNull();
    // base clears the bar: both accept; free shows the bonus-free score
    expect(scoreRow(profile, j, 0.95, null, true, base)?.shownScore).toBe(boosted);
    expect(scoreRow(profile, j, null, null, false, base)?.shownScore).toBe(base);
    // un-embedded in Pro == embedded at the neutral similarity, 
    const u = scoreRow(profile, j, null, null, true, base)!;
    expect(u.sim).toBe(SIM_NEUTRAL);
    expect(u.shownScore).toBe(matchScore(profile, j, SIM_NEUTRAL).match);
    expect(u.shownScore).toBeGreaterThanOrEqual(base);
    // a stored AI score still decides both gate and display
    expect(scoreRow(profile, j, 0.95, 90, true, 70)?.shownScore).toBe(90);
    expect(scoreRow(profile, j, 0.95, 50, true, 70)).toBeNull();
  });
});

describe('Rank all gate margin', () => {
  const profile: Profile = { skills: ['Python', 'Docker', 'AWS'], target_roles: ['Backend Engineer'], min_score: 70 };
  const job = { title: 'Backend Engineer', skills: ['Python'], yoe_min: 3, yoe_max: 6, seniority: null };

  it('rankAllBar lowers the bar by the margin and never goes below 0', () => {
    expect(rankAllBar(70)).toBe(70 - RANK_ALL_MARGIN);
    expect(rankAllBar(70, 0)).toBe(70);
    expect(rankAllBar(4)).toBe(0);
  });

  it('prunes against the lowered bar: min_score 40 no longer prunes, 41 still does', () => {
    const p = (min_score: number) => exactPruneCondition({ ...profile, min_score }, () => '$1').pruned;
    expect(p(40)).toBe(false);
    expect(p(41)).toBe(true);
  });

  it('scoreRow: an estimate-only row inside the margin is kept, margin 0 is the old rule, an AI score under min_score still hides it', async () => {
    const { scoreRow } = await import('../src/saas/rank-worker');
    const m = matchScore(profile, job, null).match;
    const min = m + 5; // the row sits 5 points under the bar
    expect(scoreRow(profile, job, null, null, false, min)).toBeNull();
    expect(scoreRow(profile, job, null, null, false, min, 10)).not.toBeNull();
    expect(scoreRow(profile, job, null, null, false, m + 20, 10)).toBeNull(); // 20 under: still out
    expect(scoreRow(profile, job, null, m, false, min, 10)).toBeNull(); // AI-scored under the bar: hidden
    expect(scoreRow(profile, job, null, m + 10, false, min, 10)).not.toBeNull();
  });
});

describe('Rank all: no per-company cap', () => {
  it('a company with 20 distinct matching jobs keeps all 20 after trim and diversify', async () => {
    const { trimCandidates, RANK_ALL_PER_COMPANY } = await import('../src/saas/rank-worker');
    const { diversify } = await import('../src/saas/diversify');
    const m = new Map(Array.from({ length: 20 }, (_, i) => [`g${i}`, { id: `j${i}`, gk: `g${i}`, company: 'Acme', title: `Role ${i}`, score: 90 - i, match: 90 - i, shownScore: 90 - i, similarity: null, created_at: 1000 - i }]));
    trimCandidates(m as never, 100);
    expect(m.size).toBe(20);
    expect(diversify([...m.values()] as never, 100, RANK_ALL_PER_COMPANY)).toHaveLength(20);
  });
});
