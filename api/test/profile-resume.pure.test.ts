import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db', () => {
  const m = { query: vi.fn(), on: vi.fn(), connect: vi.fn(), end: vi.fn() };
  return { pool: m, readPool: m, bgPool: m };
});
vi.mock('../src/redis', () => ({ redis: { on: vi.fn(), status: 'ready', get: vi.fn(), set: vi.fn() } }));

import { profileText, profileHash } from '../src/saas/embed';
import { normalizeProfile, type Profile } from '../src/saas/profile';

describe('profile resume_text embedding and normalization', () => {
  const baseProfile: Profile = {
    skills: ['TypeScript', 'Node.js'],
    target_roles: ['Backend Engineer'],
    locations: ['Remote'],
    excludes: [],
    min_score: 70,
    digest_enabled: false,
    headline: 'Senior Backend Engineer',
    summary: 'Experienced developer building APIs.',
  };

  it('normalizes resume_text and trims whitespace', () => {
    const input = {
      ...baseProfile,
      resume_text: '   Software Engineer at Acme Corp. Built payment APIs.   ',
    };
    const norm = normalizeProfile(input);
    expect(norm.resume_text).toBe('Software Engineer at Acme Corp. Built payment APIs.');
  });

  it('maps resumeText web alias to resume_text in normalizeProfile', () => {
    const input = {
      ...baseProfile,
      resumeText: '   Web alias resume text   ',
    };
    const norm = normalizeProfile(input as any);
    expect(norm.resume_text).toBe('Web alias resume text');
    expect((norm as any).resumeText).toBeUndefined();
  });

  it('includes bounded excerpt (2000 chars) with normalized whitespace in profileText after roles/headline/skills/summary', () => {
    const longResume = 'Line 1 \n\n  Line 2   with   spaces.  ' + 'x'.repeat(3000);
    const p: Profile = {
      ...baseProfile,
      resume_text: longResume,
    };
    const text = profileText(p);

    expect(text).toContain('Roles: Backend Engineer');
    expect(text).toContain('Headline: Senior Backend Engineer');
    expect(text).toContain('Skills: TypeScript, Node.js');
    expect(text).toContain('Summary: Experienced developer building APIs.');
    expect(text).toContain('Resume: Line 1 Line 2 with spaces. x');

    // Verify ordering: Roles -> Headline -> Skills -> Summary -> Resume
    const rolesIdx = text.indexOf('Roles:');
    const headlineIdx = text.indexOf('Headline:');
    const skillsIdx = text.indexOf('Skills:');
    const summaryIdx = text.indexOf('Summary:');
    const resumeIdx = text.indexOf('Resume:');

    expect(rolesIdx).toBeLessThan(headlineIdx);
    expect(headlineIdx).toBeLessThan(skillsIdx);
    expect(skillsIdx).toBeLessThan(summaryIdx);
    expect(summaryIdx).toBeLessThan(resumeIdx);

    // Verify bounded to 2000 chars of resume
    const expectedResumeContent = ('Line 1 Line 2 with spaces. ' + 'x'.repeat(3000)).slice(0, 2000);
    expect(text).toContain(`Resume: ${expectedResumeContent}`);
    expect(text).not.toContain('x'.repeat(2001));
  });

  it('changes profileHash when resume_text changes or is added', () => {
    const h1 = profileHash(baseProfile);
    const h2 = profileHash({ ...baseProfile, resume_text: 'Experienced engineer' });
    const h3 = profileHash({ ...baseProfile, resume_text: 'Different resume text' });

    expect(h1).not.toBe(h2);
    expect(h2).not.toBe(h3);
  });
});
