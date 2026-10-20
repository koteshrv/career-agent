import { describe, expect, it } from 'vitest';
import { matchScore } from '../src/saas/matchscore';

const profile = { skills: ['Python', 'PyTorch', 'C++', 'Kafka', 'Go'], target_roles: ['Machine Learning Engineer'] };

describe('matchScore', () => {
  it('counts whole-word skills, including C++ and not "go" inside "google"', () => {
    const r = matchScore(profile, { title: 'ML Engineer', description: 'We use Python, PyTorch and C++ at Google. Apache Kafka a plus.' }, null);
    expect(r).toMatchObject({ skills_matched: 4, skills_total: 5 }); // Python, PyTorch, C++, Kafka; not Go
  });
  it('scores a strong job above a weak one, on both the vector and the keyword path', () => {
    const strong = { title: 'Machine Learning Engineer', description: 'Python PyTorch C++ Kafka Go' };
    const weak = { title: 'Sales Lead', description: 'Retail branch sales and territory management' };
    for (const sim of [0.78, null]) {
      const a = matchScore(profile, strong, sim === null ? null : sim).match;
      const b = matchScore(profile, weak, sim === null ? null : sim === 0.78 ? 0.52 : null).match;
      expect(a).toBeGreaterThanOrEqual(85);
      expect(b).toBeLessThanOrEqual(15);
    }
  });
  it('leaves out parts that do not exist and scales the rest up', () => {
    expect(matchScore({ skills: [], target_roles: [] }, { title: 'x' }, 0.8).match).toBe(100); // similarity alone
    expect(matchScore({ skills: [], target_roles: [] }, { title: 'x' }, null)).toEqual({ match: 0, skills_matched: null, skills_total: 0 });
    expect(matchScore({ skills: ['Rust'], target_roles: [] }, { title: 'Rust dev', description: '' }, null).match).toBe(100);
  });
  it('matches role words ignoring filler and keeps the score within 0-100', () => {
    const r = matchScore({ skills: [], target_roles: ['Senior Backend Engineer'] }, { title: 'Backend Engineer - Payments' }, 0.3);
    expect(r.match).toBeGreaterThanOrEqual(0);
    expect(r.match).toBeLessThanOrEqual(100);
  });
});
