import { describe, expect, it } from 'vitest';
import { exactPruneCondition, rankAllBar, RANK_ALL_MARGIN } from '../src/saas/matching';
import { matchScore, W_SKILLS, W_TITLE, W_EXPERIENCE, SIM_BONUS } from '../src/saas/matchscore';
import type { Profile } from '../src/saas/profile';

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
});
