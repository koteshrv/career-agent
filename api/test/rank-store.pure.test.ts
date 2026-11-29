import { describe, expect, it } from 'vitest';
import { countryProfile, depthOf, inScope, finalScore, floorFor, readGate, scoreHash, stageBatch, statusBody, trimRows, baseScore, RANK_SCORE_VERSION, type StoredRow } from '../src/saas/rank-store';
import { SIM_NEUTRAL, matchScore } from '../src/saas/matchscore';
import { RANK_ALL_MARGIN, rankAllBar } from '../src/saas/matching';
import type { Profile } from '../src/saas/profile';

const profile: Profile = {
  skills: ['Python', 'Docker', 'AWS'], target_roles: ['Backend Engineer'], excludes: [], min_score: 70, total_yoe: 4,
} as unknown as Profile;
const job = (skills: string[], title = 'Backend Engineer') => ({ id: skills.join(','), title, skills, yoe_min: 3, yoe_max: 6, seniority: null });

describe('storage floor', () => {
  it('is the env floor, or lower when min_score is low, never negative', () => {
    expect(floorFor(70, 55)).toBe(55);
    expect(floorFor(60, 55)).toBe(50); // bar 50 < 55: keep what the list can show
    expect(floorFor(5, 55)).toBe(0);
  });
  it('stageBatch keeps only rows whose base clears the floor (embeddings are then fetched for those only)', () => {
    const rows = [job(['Python', 'Docker', 'AWS']), job(['Cobol']), job(['Cobol'], 'Chef')];
    const { survivors, base } = stageBatch(profile, rows, 55);
    expect(survivors.map((r) => r.id)).toEqual(['Python,Docker,AWS']);
    expect(base.get('Python,Docker,AWS')).toBe(baseScore(profile, rows[0]));
  });
});

describe('cap and trim', () => {
  const rows = (n: number): StoredRow[] => Array.from({ length: n }, (_, i) => ({ job_id: `j${String(i).padStart(3, '0')}`, base: 60, sim: null, score: 50 + (i % 40) }));
  it('keeps the best max by shown score, job id breaking ties, and is stable', () => {
    const kept = trimRows(rows(200), 50);
    expect(kept).toHaveLength(50);
    expect(kept.every((r, i) => i === 0 || kept[i - 1].score >= r.score)).toBe(true);
    expect(Math.min(...kept.map((r) => r.score))).toBe(80) // 40 score values x 5 rows each: the top 50 are 80..89;
    expect(trimRows([...rows(200)].reverse(), 50)).toEqual(kept);
  });
  it('a smaller set is returned whole', () => {
    expect(trimRows(rows(5), 50)).toHaveLength(5);
  });
});

describe('scoreHash (what makes a stored list rebuild)', () => {
  const h = (p: Profile, tag = 'n') => scoreHash(p, tag, 55);
  it('is stable across skill-case, role order and duplicates', () => {
    const a = h(profile);
    expect(h({ ...profile, target_roles: ['backend engineer', 'Backend Engineer'] } as Profile)).toBe(a);
    expect(h({ ...profile, skills: ['python', 'docker', 'aws'] } as Profile)).toBe(a);
  });
  it('differs by scan depth, so a plan change rebuilds', () => {
    expect(scoreHash(profile, 'n', 55, 'full')).not.toBe(scoreHash(profile, 'n', 55, 'candidates'));
    expect(scoreHash(profile, 'n', 55, 'basic')).not.toBe(scoreHash(profile, 'n', 55, 'candidates'));
    expect(scoreHash(profile, 'n', 55)).toBe(scoreHash(profile, 'n', 55, 'full'));
    expect([depthOf('pro'), depthOf('plus'), depthOf('free')]).toEqual(['full', 'candidates', 'basic']);
  });
  it('ignores fields that do not change a score', () => {
    const a = h(profile);
    const x = { ...profile, headline: 'h', summary: 's', pay_min_lpa: 30, digest_enabled: true, notice_days: 30 } as unknown as Profile;
    expect(h(x)).toBe(a);
  });
  it('is on version 4 (score curve knee 70, ceiling 85)', () => {
    expect(RANK_SCORE_VERSION).toBe(4);
  });
  it('changes with skills, roles, excludes, work mode, years, yoe_pref_min/max, country, min_score floor and the vector tag', () => {
    const a = h(profile);
    const changed = [
      { skills: ['Python', 'Docker'] }, { target_roles: ['Data Engineer'] }, { excludes: ['intern'] }, { work_mode: 'remote' },
      { total_yoe: 9 }, { yoe_pref_min: 2 }, { yoe_pref_max: 7 }, { country: 'IN' }, { preferred_cities: ['Pune'] }, { min_score: 50 },
    ].map((d) => h({ ...profile, ...d } as unknown as Profile));
    for (const c of changed) expect(c).not.toBe(a);
    expect(h(profile, 'v')).not.toBe(a);
    expect(h(profile, 'v:abc')).not.toBe(h(profile, 'v:abd')); // a re-embedded resume rescores
  });
  it('min_score above the env floor bar does not change the hash (the floor is the same)', () => {
    expect(h({ ...profile, min_score: 80 } as Profile)).toBe(h({ ...profile, min_score: 70 } as Profile));
  });
});

describe('finalScore', () => {
  const j = job(['Python', 'Docker', 'AWS', 'Kafka']);
  it('with a vector, an un-embedded job takes SIM_NEUTRAL for the score and stores sim null; the base never has a bonus', () => {
    const r = finalScore(profile, j, null, true);
    expect(r.sim).toBeNull();
    expect(r.score).toBe(matchScore(profile, j, SIM_NEUTRAL).match);
    expect(r.base).toBe(matchScore(profile, j, null).match);
  });
  it('without a vector there is no bonus; with one the stored sim is the raw cosine', () => {
    expect(finalScore(profile, j, null, false).score).toBe(finalScore(profile, j, null, false).base);
    const r = finalScore(profile, j, 0.95, true);
    expect(r.sim).toBe(0.95);
    expect(r.score).toBeGreaterThanOrEqual(r.base);
  });
});

describe('read gate (mirrors rankedPage SQL)', () => {
  it('an estimate-only row needs base >= min_score - margin; the bonus never lifts it over', () => {
    expect(readGate({ base: 62, score: 68 }, null, 70)).toBe(68);
    expect(readGate({ base: 59, score: 69 }, null, 70)).toBeNull(); // base under the bar though the shown score is close
    expect(readGate({ base: 60, score: 60 }, null, 70, 0)).toBeNull(); // margin 0 is the old strict rule
    expect(RANK_ALL_MARGIN).toBe(10);
    expect(rankAllBar(70)).toBe(60);
  });
  it('an AI score replaces the estimate and must itself reach min_score', () => {
    expect(readGate({ base: 90, score: 95 }, 50, 70)).toBeNull(); // AI says no: hidden even though the estimate is high
    expect(readGate({ base: 40, score: 40 }, 85, 70)).toBe(85); // AI says yes: shown at the AI score, base irrelevant
    expect(readGate({ base: 40, score: 40 }, 70, 70)).toBe(70);
  });
  it('a zero score is never listed', () => {
    expect(readGate({ base: 0, score: 0 }, null, 5)).toBeNull();
    expect(readGate({ base: 0, score: 0 }, 0, 0)).toBeNull();
  });
});

describe('status body (what the web polls)', () => {
  const st = (o: object) => ({ state: 'queued', version: 0, scanned: 0, total_estimate: null, started_at: null, finished_at: null, refreshing: false, error: null, ...o }) as never;
  it('no row, queued or building with nothing to serve is running/idle with progress while a build is due', () => {
    expect(statusBody(null)).toMatchObject({ state: 'idle', ready: false, progress: null, scan: 'full' });
    expect(statusBody(st({ depth: 'candidates' }))).toMatchObject({ scan: 'candidates' });
    expect(statusBody(st({ state: 'queued' }))).toMatchObject({ state: 'running', ready: false, progress: { scanned: 0, total_estimate: null } });
    expect(statusBody(st({ state: 'building', scanned: 5000, total_estimate: 146000 }))).toMatchObject({ state: 'running', progress: { scanned: 5000, total_estimate: 146000 } });
  });
  it('a served version is ready even while a newer one builds (refreshing)', () => {
    expect(statusBody(st({ state: 'ready', version: 2 }), 1234)).toMatchObject({ state: 'ready', ready: true, refreshing: false, ranked: 1234, progress: null });
    expect(statusBody(st({ state: 'building', version: 2, refreshing: true, scanned: 10 }))).toMatchObject({ state: 'ready', ready: true, refreshing: true, phase: 'refreshing' });
  });
  it('a failed first build reports the error and is not ready', () => {
    expect(statusBody(st({ state: 'failed', error: 'build_failed' }))).toMatchObject({ state: 'idle', ready: false, error: 'build_failed' });
  });
});

describe('extra countries', () => {
  const base = { skills: ['sql'], target_roles: [], excludes: [], preferred_cities: ['Pune'], country: 'IN' } as any;
  it('inScope follows country, else open_to', () => {
    expect(inScope(base, 'IN')).toBe(true);
    expect(inScope(base, 'ES')).toBe(false);
    expect(inScope({ ...base, country: undefined }, 'ES')).toBe(false);
    expect(inScope({ ...base, open_to: { india: true, remote: 'none', relocate_countries: ['DE'] } }, 'DE')).toBe(true);
    expect(inScope({ ...base, open_to: { india: false, remote: 'none', relocate_countries: [] } }, 'IN')).toBe(false);
  });
  it('countryProfile swaps the country and drops home cities and open_to', () => {
    const p = countryProfile({ ...base, open_to: { india: true, remote: 'none', relocate_countries: [] } }, 'ES');
    expect([p.country, p.open_to, p.preferred_cities]).toEqual(['ES', undefined, []]);
  });
});

describe('freshness weighting of Best match', () => {
  it('boosts under 7 days, is neutral to 21, then loses 1 point per 4 days, capped at 12', async () => {
    const { freshnessAdj, FRESH_BOOST, STALE_MAX } = await import('../src/saas/matching');
    expect(freshnessAdj(0)).toBe(FRESH_BOOST);
    expect(freshnessAdj(3.5)).toBeCloseTo(FRESH_BOOST / 2);
    expect(freshnessAdj(7)).toBe(0);
    expect(freshnessAdj(21)).toBe(0);
    expect(freshnessAdj(32)).toBeCloseTo(-2.75);
    expect(freshnessAdj(41)).toBe(-5);
    expect(freshnessAdj(1000)).toBe(-STALE_MAX);
    expect(STALE_MAX).toBe(12);
    expect(freshnessAdj(-2)).toBe(FRESH_BOOST); // a future date is as fresh as today
  });
  it('a 32-day-old posting no longer beats an equal-fit fresh one, nor a slightly weaker week-old one', async () => {
    const { freshnessAdj } = await import('../src/saas/matching');
    const rank = (shown: number, age: number) => shown + freshnessAdj(age);
    expect(rank(80, 1)).toBeGreaterThan(rank(80, 8));
    expect(rank(98, 32)).toBeLessThan(rank(98, 2));
    expect(rank(96, 5)).toBeGreaterThan(rank(98, 32));
    expect(rank(98, 70)).toBeGreaterThan(rank(80, 1)); // a much better fit still beats the swing
  });
  it('the SQL carries the same constants', async () => {
    const { freshnessSql } = await import('../src/saas/matching');
    expect(freshnessSql('posted')).toMatch(/< 7 THEN 5 \* /);
    expect(freshnessSql('posted')).toMatch(/> 21 THEN -LEAST\(12, /);
  });
});
