import { describe, it, expect } from 'vitest';
import { keywordQuery } from '../src/saas/matching.js';
import { matchScore, W_SKILLS } from '../src/saas/matchscore.js';
import type { Profile } from '../src/saas/profile.js';

describe('Free rank-all skill overlap pure unit tests', () => {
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
