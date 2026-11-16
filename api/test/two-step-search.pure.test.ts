import { describe, expect, it } from 'vitest';
import { STEP2_THRESHOLD, type SearchMeta } from '../src/app';
import { buildPlan, textCond, STEP1_TSV_EXPR, type Cand } from '../src/search/rank';

describe('two-step typed search constants and SQL expressions', () => {
  it('STEP2_THRESHOLD is 30', () => {
    expect(STEP2_THRESHOLD).toBe(30);
  });

  it('STEP1_TSV_EXPR matches the migration index definition', () => {
    expect(STEP1_TSV_EXPR).toBe('step1_tsv(title, company, skills)');
  });

  it('textCond with step1 scope uses STEP1_TSV_EXPR instead of search_tsv', () => {
    const plan = buildPlan(['staff engineer']);
    const cond = textCond(plan, [0], 'all', 'step1');
    expect(cond.sql).toContain('step1_tsv(title, company, skills) @@');
    expect(cond.sql).not.toContain('search_tsv');
  });

  it('textCond with body scope uses search_tsv', () => {
    const plan = buildPlan(['staff engineer']);
    const cond = textCond(plan, [0], 'all', 'body');
    expect(cond.sql).toContain('search_tsv @@');
  });
});

describe('two-step search deduplication and description_from marker logic', () => {
  const makeCand = (id: string, gk = id): Cand => ({
    id,
    gk,
    company: 'Acme',
    title: 'Engineer',
    pa: Date.now(),
    tm: 0,
    sm: 0,
    am: 0,
    pt: false,
    pb: false,
  });

  function simulateTwoStepMerge(
    step1Rows: Cand[],
    step2Rows: Cand[],
    offset = 0,
    limit = 20
  ): { page: Cand[]; meta: SearchMeta } {
    // 1. If step 1 yields <= STEP2_THRESHOLD, step 2 runs; otherwise skipped.
    const step2Ran = step1Rows.length <= STEP2_THRESHOLD;
    const step1Ids = new Set(step1Rows.map((c) => c.id));
    const step1Gks = new Set(step1Rows.map((c) => c.gk));

    // 2. Step 2 rows are appended AFTER step 1 rows, de-duplicated by id.
    const step2Filtered = step2Ran
      ? step2Rows.filter((c) => !step1Ids.has(c.id) && !step1Gks.has(c.gk))
      : [];
    const ordered = [...step1Rows, ...step2Filtered];

    // 3. Page slice
    const page = ordered.slice(offset, offset + limit);

    // 4. description_from calculation
    const step2IdSet = new Set(step2Filtered.map((c) => c.id));
    const descFrom = page.findIndex((r) => step2IdSet.has(r.id));

    const meta: SearchMeta = {
      mode: ordered.length ? 'all' : 'none',
      terms: [],
      expanded: [],
      suggestions: [],
      ...(descFrom >= 0 ? { description_from: descFrom } : {}),
    };

    return { page, meta };
  }

  it('skips step 2 when step 1 yields > 30 results', () => {
    const step1 = Array.from({ length: 35 }, (_, i) => makeCand(`s1-${i}`));
    const step2 = [makeCand('s2-1'), makeCand('s2-2')];
    const { page, meta } = simulateTwoStepMerge(step1, step2, 0, 20);

    expect(page.length).toBe(20);
    expect(page.every((c) => c.id.startsWith('s1-'))).toBe(true);
    expect(meta.description_from).toBeUndefined();
  });

  it('runs step 2 and appends after step 1 with description_from marker when step 1 <= 30', () => {
    const step1 = Array.from({ length: 12 }, (_, i) => makeCand(`s1-${i}`));
    const step2 = Array.from({ length: 10 }, (_, i) => makeCand(`s2-${i}`));
    const { page, meta } = simulateTwoStepMerge(step1, step2, 0, 20);

    expect(page.length).toBe(20);
    expect(page.slice(0, 12).map((c) => c.id)).toEqual(step1.map((c) => c.id));
    expect(page.slice(12, 20).map((c) => c.id)).toEqual(step2.slice(0, 8).map((c) => c.id));
    expect(meta.description_from).toBe(12);
  });

  it('sets description_from = 0 when step 1 yields 0 results and step 2 produces results', () => {
    const step1: Cand[] = [];
    const step2 = [makeCand('s2-1'), makeCand('s2-2')];
    const { page, meta } = simulateTwoStepMerge(step1, step2, 0, 20);

    expect(page.length).toBe(2);
    expect(meta.description_from).toBe(0);
  });

  it('omits description_from when step 2 yields 0 rows', () => {
    const step1 = [makeCand('s1-1'), makeCand('s1-2')];
    const step2: Cand[] = [];
    const { page, meta } = simulateTwoStepMerge(step1, step2, 0, 20);

    expect(page.length).toBe(2);
    expect(meta.description_from).toBeUndefined();
  });

  it('de-duplicates step 2 rows by id when they were already in step 1', () => {
    const step1 = [makeCand('shared-1'), makeCand('shared-2')];
    const step2 = [makeCand('shared-1'), makeCand('s2-only')];
    const { page, meta } = simulateTwoStepMerge(step1, step2, 0, 20);

    expect(page.map((c) => c.id)).toEqual(['shared-1', 'shared-2', 's2-only']);
    expect(meta.description_from).toBe(2);
  });

  it('handles pagination correctly when page contains only step 1 rows', () => {
    const step1 = Array.from({ length: 25 }, (_, i) => makeCand(`s1-${i}`));
    const step2 = Array.from({ length: 10 }, (_, i) => makeCand(`s2-${i}`));
    // Page 1: offset 0, limit 20 -> rows 0..19 are all from step 1
    const { page, meta } = simulateTwoStepMerge(step1, step2, 0, 20);

    expect(page.length).toBe(20);
    expect(meta.description_from).toBeUndefined();

    // Page 2: offset 20, limit 20 -> rows 20..24 are from step 1 (5 items), rows 25..34 from step 2
    const page2 = simulateTwoStepMerge(step1, step2, 20, 20);
    expect(page2.page.length).toBe(15);
    expect(page2.meta.description_from).toBe(5);
  });
});
