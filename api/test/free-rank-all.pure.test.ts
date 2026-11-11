import { describe, it, expect } from 'vitest';
import { exactSnapKey, skillOverlapSnapKey, SKILL_OVERLAP_SNAP_TTL_S, keywordQuery } from '../src/saas/matching.js';
import { matchScore, W_SKILLS } from '../src/saas/matchscore.js';
import type { Profile } from '../src/saas/profile.js';

describe('Free rank-all skill overlap pure unit tests', () => {
  it('generates distinct keys for exact vs skill overlap snapshots', () => {
    const profile: Profile = {
      skills: ['TypeScript', 'React'],
      target_roles: ['Frontend Engineer'],
      locations: [],
      excludes: [],
      min_score: 50,
      digest_enabled: false,
    };
    const userId = '11111111-1111-1111-1111-111111111111';
    const exactKey = exactSnapKey(userId, '0', profile, {}, 'marker-1');
    const freeKey = skillOverlapSnapKey(userId, '0', profile, {}, 'marker-1');

    expect(exactKey).toMatch(/^exact:snap:11111111/);
    expect(freeKey).toMatch(/^exact:snap:free:11111111/);
    expect(exactKey).not.toEqual(freeKey);
  });

  it('uses positive TTL for skill overlap snapshot cache', () => {
    expect(SKILL_OVERLAP_SNAP_TTL_S).toBeGreaterThanOrEqual(60);
  });

  it('keywordQuery combines roles and skills with or-syntax', () => {
    const q = keywordQuery(['Frontend Engineer', 'React', 'TypeScript']);
    expect(q).toContain('Frontend Engineer');
    expect(q).toContain('React');
    expect(q).toContain(' or ');
  });

  it('computes skill-overlap match score with W_SKILLS = 0.5 without AI/vector', () => {
    expect(W_SKILLS).toBe(0.5);

    const profile = {
      skills: ['TypeScript', 'React', 'Node.js'],
      target_roles: ['Software Engineer'],
    };

    // Full skill overlap (3/3), matching role
    const fullMatch = matchScore(
      profile,
      {
        title: 'Software Engineer',
        skills: ['TypeScript', 'React', 'Node.js'],
      },
      null // No similarity vector (cheap path)
    );

    // Partial skill overlap (1/3)
    const partialMatch = matchScore(
      profile,
      {
        title: 'Software Engineer',
        skills: ['TypeScript', 'Python', 'Go'],
      },
      null
    );

    // Zero skill overlap (0/3)
    const noSkillMatch = matchScore(
      profile,
      {
        title: 'Software Engineer',
        skills: ['Ruby', 'Rails', 'Elixir'],
      },
      null
    );

    expect(fullMatch.match).toBeGreaterThan(partialMatch.match);
    expect(partialMatch.match).toBeGreaterThan(noSkillMatch.match);
    expect(fullMatch.skills_matched).toBe(3);
    expect(partialMatch.skills_matched).toBe(1);
    expect(noSkillMatch.skills_matched).toBe(0);
  });
});
