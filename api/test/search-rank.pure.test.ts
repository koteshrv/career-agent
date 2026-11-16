import { describe, expect, it } from 'vitest';
import { buildPlan, cheapPlan, flagsSql, hasQuoted, isFull, loosePlan, MAX_UNITS, rankRows, rarity, scoreCand, strongestUnits, suggestions, surfaceForms, textCond, windowSize, type Cand } from '../src/search/rank';
import { synonymsOf } from '../src/search/synonyms';

const marks = (s: string) => (s.match(/\?/g) ?? []).length;
const NOW = Date.parse('2026-06-01T00:00:00Z');
const cand = (o: Partial<Cand> & { id: string }): Cand =>
  ({ gk: o.id, company: `co-${o.id}`, pa: NOW, tm: 0, sm: 0, am: 0, pt: false, pb: false, ...o }) as Cand;
/** The slot indexes of unit u as a bitmask. */
const bits = (plan: ReturnType<typeof buildPlan>, ...us: number[]) => plan.slots.reduce((m, s, k) => (us.includes(s.unit) ? m | (1 << k) : m), 0);

describe('buildPlan', () => {
  it('keeps a known phrase as one unit and expands synonyms', () => {
    const p = buildPlan(['azure apim python github actions']);
    // "azure apim" is two words (so a thin result gets partial matches); "azure api management" and "github actions" are one unit each
    expect(p.units).toEqual(['azure', 'apim', 'python', 'github actions']);
    expect(p.expanded).toEqual(expect.arrayContaining([{ from: 'apim', to: 'azure api management' }, { from: 'github actions', to: 'gh actions' }]));
    expect(buildPlan(['azure api management']).units).toEqual(['azure api management']);
    expect(p.free).toBe(true);
    expect(p.phrase).toBe('azure apim python github actions');
  });
  it('cheapPlan drops the multi-word synonym phrases and keeps what was typed', () => {
    const p = buildPlan(['azure apim github actions']);
    const c = cheapPlan(p);
    expect(c.slots.map((s) => s.text)).toEqual(['azure', 'apim', 'github actions']);
    expect(textCond(c, [1], 'all').params).toEqual(['apim']);
  });
  it('turns a city into a column slot next to its word', () => {
    const p = buildPlan(['react developer pune']);
    expect(p.units).toEqual(['react', 'developer', 'pune']);
    expect(p.slots.filter((s) => s.unit === 2).map((s) => s.kind)).toEqual(['and', 'city']);
  });
  it('treats comma terms as alternatives, each one unit', () => {
    const p = buildPlan(['react', 'angular developer']);
    expect(p.units).toEqual(['react', 'angular developer']);
    expect(p.free).toBe(false);
    expect(p.phrase).toBeNull();
  });
  it('drops filler words, dedupes, keeps node.js and c++, caps the units', () => {
    expect(buildPlan(['the senior react and react jobs in node.js c++']).units).toEqual(['senior', 'react', 'node.js', 'c++']);
    expect(buildPlan(['a b c d e f g h i j k']).units.length).toBeLessThanOrEqual(MAX_UNITS);
  });
  it('adds the extra words (parser skills) as plain units', () => {
    expect(buildPlan(['developer'], ['python', 'django']).units).toEqual(['developer', 'python', 'django']);
  });
  it('never makes java a synonym of javascript', () => {
    expect(synonymsOf('java')).toEqual([]);
    expect(synonymsOf('javascript')).not.toContain('java');
    expect(buildPlan(['java']).slots.map((s) => s.text)).toEqual(['java']);
  });
  it('is empty for only filler', () => {
    expect(buildPlan(['the and of']).units).toEqual([]);
  });
});

describe('text conditions', () => {
  const plan = buildPlan(['azure apim python pune']);
  const all = plan.units.map((_, i) => i);
  it('has one placeholder per param, in every shape', () => {
    for (const mode of ['all', 'any'] as const) for (const scope of ['body', 'title', 'step1'] as const) {
      const c = textCond(plan, all, mode, scope);
      expect(marks(c.sql)).toBe(c.params.length);
    }
    const f = flagsSql(plan);
    expect(marks(f.joins)).toBe(f.params.length);
  });
  it('ANDs units and ORs synonyms inside one unit', () => {
    const c = textCond(buildPlan(['azure apim python']), [1, 2], 'all');
    expect(c.sql).toMatch(/search_tsv @@ \(\(.*\|\|.*\) && \(.*\)\)/);
    expect(c.params).toEqual(expect.arrayContaining(['apim', 'azure api management', 'python']));
  });
  it('step1 scope uses the step1 index expression step1_tsv(title, company, skills)', () => {
    const s1 = textCond(plan, all, 'all', 'step1');
    expect(s1.sql).toContain('step1_tsv(title, company, skills)');
    expect(s1.sql).toContain('cities && ?::text[]');
  });
  it('title scope uses the title index expression; a city also matches the cities column', () => {
    const t = textCond(plan, all, 'all', 'title');
    expect(t.sql).toContain(`to_tsvector('english', coalesce(title, ''))`);
    expect(t.sql).toContain('cities && ?::text[]');
    expect(textCond(plan, [3], 'any').sql).toContain('cities &&');
  });
  it('is `true` / `false` when empty', () => {
    expect(textCond(plan, [], 'all').sql).toBe('true');
    expect(textCond(plan, [], 'any').sql).toBe('false');
  });
});

describe('scoring', () => {
  const plan = buildPlan(['kubernetes python docker']);
  const U0 = bits(plan, 0), U1 = bits(plan, 1), U2 = bits(plan, 2), ALL = U0 | U1 | U2;
  const score = (c: Partial<Cand>) => scoreCand(plan, cand({ id: 'x', ...c }), NOW);
  it('every word in the title > in title or skills > in the text', () => {
    const title = score({ tm: ALL, am: ALL });
    const skills = score({ tm: U0, sm: U1 | U2, am: ALL });
    const body = score({ am: ALL });
    expect(title).toBeGreaterThan(skills);
    expect(skills).toBeGreaterThan(body);
    expect(isFull(body)).toBe(true);
  });
  it('a title hit counts more than a skills hit, and a skills hit more than the text', () => {
    expect(score({ tm: U0 | U1, am: U0 | U1 })).toBeGreaterThan(score({ sm: U0 | U1, am: U0 | U1 }));
    expect(score({ sm: U0 | U1, am: U0 | U1 })).toBeGreaterThan(score({ am: U0 | U1 }));
  });
  it('more words hit beats where they hit; partial stays below full', () => {
    const two = score({ tm: U0 | U1, am: U0 | U1 });
    const one = score({ tm: U0, am: U0 });
    expect(two).toBeGreaterThan(one);
    expect(isFull(two)).toBe(false);
    expect(score({ am: ALL })).toBeGreaterThan(two);
  });
  it('a synonym hit counts a little less than the typed word', () => {
    const syn = plan.slots.findIndex((s) => s.unit === 0 && s.text === 'k8s');
    const typed = plan.slots.findIndex((s) => s.unit === 0 && s.text === 'kubernetes');
    const a = score({ tm: (1 << typed) | U1 | U2, am: ALL });
    const b = score({ tm: (1 << syn) | U1 | U2, am: ALL });
    expect(a).toBeGreaterThan(b);
    expect(isFull(b)).toBe(true);
  });
  it('a whole-phrase hit and recency are tie-breaks', () => {
    expect(score({ am: ALL, pt: true })).toBeGreaterThan(score({ am: ALL, pb: true }));
    expect(score({ am: ALL, pb: true })).toBeGreaterThan(score({ am: ALL }));
    expect(score({ am: ALL, pa: NOW })).toBeGreaterThan(score({ am: ALL, pa: NOW - 200 * 86_400_000 }));
  });
  it('rarity weighs a rare word above a common one only when partial', () => {
    const p = buildPlan(['rust developer']);
    const idf = rarity([40, 1001], 1001);
    const rustSkill = cand({ id: 'a', sm: bits(p, 0), am: bits(p, 0) });
    const devTitle = cand({ id: 'b', tm: bits(p, 1), am: bits(p, 1) });
    expect(scoreCand(p, devTitle, NOW)).toBeGreaterThan(scoreCand(p, rustSkill, NOW));
    expect(scoreCand(p, rustSkill, NOW, idf)).toBeGreaterThan(scoreCand(p, devTitle, NOW, idf));
    const full = cand({ id: 'c', am: bits(p, 0, 1) });
    expect(scoreCand(p, full, NOW, idf)).toBe(scoreCand(p, full, NOW));
  });
  it('rarity is 1..3', () => {
    expect(rarity([0, 1000, 5000], 1000).map((x) => +x.toFixed(2))).toEqual([3, 1, 1]);
  });
});

describe('stem collisions and the common-word window', () => {
  const plan = buildPlan(['developer']);
  const U = bits(plan, 0);
  const score = (c: Partial<Cand>) => scoreCand(plan, cand({ id: 'x', ...c }), NOW);
  it('the literal forms of a word: itself, plural, singular', () => {
    expect(surfaceForms('developer')).toEqual(['developer', 'developers']);
    expect(surfaceForms('jobs')).toEqual(['jobs', 'jobss', 'job']);
  });
  it('a title that only matches by stem (Development) ranks below the exact one, not below a text-only hit', () => {
    const exact = score({ tm: U, xm: U, am: U }), stem = score({ tm: U, xm: 0, am: U }), body = score({ am: U });
    expect(exact).toBeGreaterThan(stem);
    expect(stem).toBeGreaterThanOrEqual(body);
    expect(score({ tm: U, am: U })).toBe(exact); // no xm: every title hit is exact
  });
  it('windowSize: none for no hits or a word too rare for the window, else enough rows for 1.4 x K matches (at least the sample)', () => {
    expect(windowSize(0, 3000, 300, 30000)).toBeNull();
    expect(windowSize(4, 3000, 300, 30000)).toBeNull();
    expect(windowSize(574, 3000, 300, 30000)).toBe(3000);
    expect(windowSize(168, 3000, 300, 30000)).toBe(7500);
  });
});

describe('rankRows', () => {
  const plan = buildPlan(['python']);
  it('keeps the best row of a job group and orders best-first', () => {
    const rows = [
      cand({ id: 'a1', gk: 'A', am: 1 }), cand({ id: 'a2', gk: 'A', tm: 1, am: 1 }),
      cand({ id: 'b', gk: 'B', sm: 1, am: 1 }),
    ];
    expect(rankRows(plan, rows, NOW).map((r) => r.row.id)).toEqual(['a2', 'b']);
  });
  it('ranks a company\'s later jobs a little lower, never into the partial range', () => {
    const rows = Array.from({ length: 30 }, (_, i) => cand({ id: `s${i}`, company: 'Same', am: 1, pa: NOW - i }));
    const out = rankRows(plan, [...rows, cand({ id: 'other', company: 'Other', am: 1, pa: NOW - 1e9 })], NOW);
    expect(out[0].row.id).toBe('s0');
    expect(out.slice(0, 5).map((r) => r.row.id)).toContain('other');
    expect(out.every((r) => isFull(r.score))).toBe(true);
  });
  it('is stable for equal scores (newer first, then id)', () => {
    const rows = [cand({ id: 'b', am: 1, pa: NOW }), cand({ id: 'a', am: 1, pa: NOW }), cand({ id: 'c', am: 1, pa: NOW + 1 })];
    expect(rankRows(plan, rows, NOW).map((r) => r.row.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('suggestions', () => {
  it('drops the rarest word, and tries a synonym for a word nothing has', () => {
    expect(suggestions(buildPlan(['apim python']), [0, 400])).toEqual(['python', 'api management python', 'azure api management python']);
    const s = suggestions(buildPlan(['k8s engineer']), [0, 900]);
    expect(s).toContain('kubernetes engineer');
    expect(s).toContain('engineer');
  });
  it('is empty for one word with results', () => {
    expect(suggestions(buildPlan(['python']), [10])).toEqual([]);
  });
});

describe('multi-word queries and strongestUnits', () => {
  it('handles azure apim: selects apim over azure', () => {
    const p = buildPlan(['azure apim']);
    expect(p.units).toEqual(['azure', 'apim']);
    expect(strongestUnits(p)).toEqual([1]); // apim is more specific
  });

  it('handles java spring boot: selects spring boot over generic java', () => {
    const p = buildPlan(['java spring boot']);
    expect(p.units).toEqual(['java', 'spring boot']);
    expect(strongestUnits(p)).toEqual([1]);
  });

  it('handles devops hyderabad: preserves city unit alongside tech unit', () => {
    const p = buildPlan(['devops hyderabad']);
    expect(p.units).toEqual(['devops', 'hyderabad']);
    expect(strongestUnits(p)).toEqual([0, 1]);

    const c = textCond(p, [0, 1], 'all', 'body');
    expect(c.sql).toContain('search_tsv @@');
    expect(c.sql).toContain('(cities && ?::text[] OR (cities IS NULL AND location ~* ?))');
    expect(c.sql).not.toContain("search_tsv @@ (plainto_tsquery('english', ?)) OR cities");
  });

  it('handles react native: single phrase unit preserved', () => {
    const p = buildPlan(['react native']);
    expect(p.units).toEqual(['react native']);
    expect(strongestUnits(p)).toEqual([0]);
  });

  it('cheapPlan drops multi-word synonym phrases', () => {
    const p = buildPlan(['apim']);
    expect(p.slots.some((s) => s.kind === 'phrase')).toBe(true);
    const cp = cheapPlan(p);
    expect(cp.slots.some((s) => s.kind === 'phrase')).toBe(false);
  });
});

describe('exact phrase quotes', () => {
  it('quoted phrase becomes one phrase unit without synonyms and uses phraseto_tsquery', () => {
    const p = buildPlan(['"spring boot"']);
    expect(p.units).toEqual(['spring boot']);
    expect(p.slots).toHaveLength(1);
    expect(p.slots[0]).toEqual({ unit: 0, text: 'spring boot', kind: 'phrase', weight: 1, quoted: true });
    expect(p.expanded).toEqual([]); // no synonyms like springboot
    expect(p.phrase).toBe('spring boot');

    const c = textCond(p, [0], 'all');
    expect(c.sql).toContain("phraseto_tsquery('english', ?)");
    expect(c.params).toEqual(['spring boot']);

    // Scoring bonus for whole phrase
    const rowWithPhrase = cand({ id: '1', tm: 1, am: 1, pt: true });
    const rowWithoutPhrase = cand({ id: '2', tm: 1, am: 1, pt: false });
    expect(scoreCand(p, rowWithPhrase, NOW)).toBeGreaterThan(scoreCand(p, rowWithoutPhrase, NOW));
    expect(scoreCand(p, rowWithPhrase, NOW) - scoreCand(p, rowWithoutPhrase, NOW)).toBe(50);
  });

  it('mixed quoted + plain', () => {
    const p = buildPlan(['"spring boot" java']);
    expect(p.units).toEqual(['spring boot', 'java']);
    expect(p.slots.find((s) => s.unit === 0)?.kind).toBe('phrase');
    expect(p.slots.find((s) => s.unit === 1)?.kind).toBe('and');
    expect(p.phrase).toBe('spring boot java');
    expect(strongestUnits(p)).toEqual([0]); // requires phrase unit

    const p2 = buildPlan(['developer "node.js" kubernetes']);
    expect(p2.units).toEqual(['developer', 'node.js', 'kubernetes']);
    expect(p2.slots.find((s) => s.unit === 1)?.kind).toBe('phrase');
  });

  it('unclosed quote is treated as plain text', () => {
    const p = buildPlan(['"developer']);
    expect(p.units).toEqual(['developer']);
    expect(p.slots[0].kind).toBe('and');

    const p2 = buildPlan(['java "spring boot']);
    expect(p2.units).toEqual(['java', 'spring boot']); // spring boot joined as known phrase or plain words
  });

  it('empty quotes are ignored', () => {
    expect(buildPlan(['""']).units).toEqual([]);
    expect(buildPlan(['"   "']).units).toEqual([]);
    expect(buildPlan(['"" java']).units).toEqual(['java']);
    expect(buildPlan(['"   " python ""']).units).toEqual(['python']);
  });

  it('unquoted behaviour unchanged and single quotes stay as apostrophes', () => {
    const unquoted = buildPlan(['spring boot']);
    // Unquoted spring boot expands synonyms (e.g. springboot)
    expect(unquoted.expanded).toEqual(expect.arrayContaining([{ from: 'spring boot', to: 'springboot' }]));

    const single = buildPlan(["'spring boot'"]);
    expect(single.units).toEqual(['spring boot']);

    const words = buildPlan(['react developer']);
    expect(words.units).toEqual(['react', 'developer']);
    expect(words.slots.every((s) => s.kind === 'and')).toBe(true);
  });

  it('caps one phrase at a sensible length (6 words)', () => {
    const p = buildPlan(['"one two three four five six seven eight"']);
    expect(p.units).toEqual(['one two three four five six']);
    expect(p.slots[0].text).toBe('one two three four five six');
  });
});

describe('mined phrases', () => {
  it('keeps a common skill phrase as one unit, but not a role title', () => {
    expect(buildPlan(['data governance java']).units).toEqual(['data governance', 'java']);
    expect(buildPlan(['java developer']).units).toEqual(['java', 'developer']);
  });
});

describe('loosePlan', () => {
  it('reads a quoted phrase as its words when time ran out, and leaves everything else', () => {
    const p = buildPlan(['"azure api management"']);
    expect(p.slots[0].kind).toBe('phrase');
    expect(loosePlan(p).slots[0].kind).toBe('and');
    expect(loosePlan(p).slots[0].text).toBe('azure api management');
    expect(hasQuoted(p)).toBe(true);
    expect(hasQuoted(buildPlan(['spring boot']))).toBe(false);
  });
});
