import { describe, expect, it, vi } from 'vitest';

// resume.ts imports the rate limiter: mock what it pulls in (no database or Redis in this file).
const mockPool = { query: vi.fn(), on: vi.fn(), connect: vi.fn(), end: vi.fn() };
vi.mock('../src/db', () => ({ pool: mockPool, readPool: mockPool, bgPool: mockPool }));
vi.mock('../src/redis', () => ({ redis: { on: vi.fn(), status: 'ready' }, checkRateLimit: vi.fn(async () => true) }));

const { normalizeResume, resumeSchema, resumeToLatex, TEMPLATES } = await import('../src/saas/resume');
const { LOOKS, TEMPLATE, typstSource } = await import('../src/saas/resume-typst');
const { SAMPLE } = await import('../scripts/template-thumbs');

const NEW = ['awesome', 'moderncv', 'sidebar', 'elegant'] as const;

describe('resume templates', () => {
  it('lists the eight original ids and the four own-layout looks, in the schema too', () => {
    expect(TEMPLATES).toEqual(['classic', 'modern', 'compact', 'india', 'jake', 'harvard', 'executive', 'minimal', ...NEW]);
    expect(resumeSchema.properties.template.enum).toEqual([...TEMPLATES]);
  });

  it.each(NEW)('normalisation keeps %s', (template) => {
    expect(normalizeResume({ name: 'A', template }).template).toBe(template);
  });

  it('picks the source by id: the new looks have their own, the rest share the original', () => {
    for (const id of TEMPLATES) expect(typstSource(id)).toBe((NEW as readonly string[]).includes(id) ? LOOKS : TEMPLATE);
    // Every look the sources branch on is in the id list (a missing key would fail at render time).
    for (const id of NEW) expect(LOOKS).toContain(`${id}: (font:`);
  });

  it('the sources are static: they read data.json and never include or evaluate anything else', () => {
    for (const src of [TEMPLATE, LOOKS]) {
      expect(src.startsWith('#let d = json("data.json")')).toBe(true);
      expect(src).not.toMatch(/\b(eval|include|read|image|plugin)\(|#import/);
    }
  });

  it.each(NEW)('resumeToLatex works for %s', (template) => {
    const tex = resumeToLatex(normalizeResume({ ...SAMPLE, template }));
    expect(tex).toContain('\\section*{Experience}');
    expect(tex).toContain('Northwind Payments');
    expect(tex.trim().endsWith('\\end{document}')).toBe(true);
  });
});
