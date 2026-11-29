import { describe, expect, it } from 'vitest';
import {
  ALERT_BATCH, type AlertGroup, chunk, companyKey, dedupeGroups, groupMessages, MAX_FOLLOWS, MAX_LOOKBACK_MS, MAX_SEARCH_ALERTS,
  OVERLAP_MS, pushState, searchWhere, sinceFor,
} from '../src/saas/followAlerts';
import { buildPlan, textCond } from '../src/search/rank';

const job = (n: number, extra: Partial<{ title: string; company: string; location: string | null }> = {}) =>
  ({ job_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, title: `Job ${n}`, company: 'Acme', location: 'Pune', ...extra });
const group = (id: string, n: number, from = 1, kind: 'company' | 'search' = 'company'): AlertGroup =>
  ({ id, kind, label: 'Acme', jobs: Array.from({ length: n }, (_, i) => job(from + i)) });

describe('limits', () => {
  it('are 10 follows and 5 search alerts, 10 jobs per message', () => {
    expect([MAX_FOLLOWS, MAX_SEARCH_ALERTS, ALERT_BATCH]).toEqual([10, 5, 10]);
  });
});

describe('companyKey', () => {
  it('trims and lower-cases, so "  Acme Corp " and "acme corp" are one follow', () => {
    expect(companyKey('  Acme Corp ')).toBe('acme corp');
    expect(companyKey('ACME\0')).toBe('acme');
    // one canonical key: a follow on 'cisco' matches stored 'Cisco (cisco)', a real bracket stays
    expect(companyKey('cisco')).toBe(companyKey('Cisco (cisco)'));
    expect(companyKey('Acme (India)')).toBe('acme (india)');
  });
});

describe('pushState', () => {
  it('is on only for push + Pro + Telegram linked, and says why not otherwise', () => {
    expect(pushState(true, true, true)).toEqual({ push: true, push_enabled: true, push_reason: null });
    expect(pushState(true, false, true)).toEqual({ push: true, push_enabled: false, push_reason: 'upgrade_required' });
    expect(pushState(true, false, false).push_reason).toBe('upgrade_required');
    expect(pushState(true, true, false)).toEqual({ push: true, push_enabled: false, push_reason: 'telegram_not_linked' });
    expect(pushState(false, true, true)).toEqual({ push: false, push_enabled: false, push_reason: null });
  });
});

describe('sinceFor', () => {
  const now = new Date('2026-11-09T12:00:00Z');
  it('reaches back by the overlap from the watermark', () => {
    const w = new Date(now.getTime() - 3600_000);
    expect(sinceFor(w, now).getTime()).toBe(w.getTime() - OVERLAP_MS);
  });
  it('never goes further back than the lookback', () => {
    const old = new Date(now.getTime() - 30 * 86400_000);
    expect(sinceFor(old, now).getTime()).toBe(now.getTime() - MAX_LOOKBACK_MS);
  });
});

describe('chunk', () => {
  it('splits into batches of at most 10', () => {
    expect(chunk(Array.from({ length: 25 }, (_, i) => i)).map((c) => c.length)).toEqual([10, 10, 5]);
    expect(chunk([])).toEqual([]);
    expect(chunk([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
  });
});

describe('dedupeGroups', () => {
  it('drops jobs already alerted', () => {
    const out = dedupeGroups([group('a', 3)], new Set([job(2).job_id]));
    expect(out[0].jobs.map((j) => j.title)).toEqual(['Job 1', 'Job 3']);
  });
  it('gives a job in two groups to the first one only', () => {
    const out = dedupeGroups([group('a', 2, 1), group('b', 2, 2, 'search')], new Set());
    expect(out[0].jobs.map((j) => j.title)).toEqual(['Job 1', 'Job 2']);
    expect(out[1].jobs.map((j) => j.title)).toEqual(['Job 3']);
  });
  it('does not mutate its input', () => {
    const g = group('a', 2);
    dedupeGroups([g], new Set([job(1).job_id]));
    expect(g.jobs).toHaveLength(2);
  });
});

describe('groupMessages', () => {
  it('batches 23 jobs into 10 + 10 + 3, each message covering exactly its jobs', () => {
    const msgs = groupMessages(group('a', 23), 'https://app.test');
    expect(msgs.map(([, jobs]) => jobs.length)).toEqual([10, 10, 3]);
    expect(msgs[0][0]).toContain('<b>10 new jobs at Acme</b>');
    expect(msgs[2][0]).toContain('<b>3 new jobs at Acme</b>');
    expect(msgs[0][0].split('\n')).toHaveLength(11);
    expect(msgs[0][0]).toContain('href="https://app.test/jobs/00000000-0000-4000-8000-000000000001"');
  });
  it('says "job" for one, names the search, and shows the company on search alerts', () => {
    const [[text]] = groupMessages({ ...group('s', 1, 1, 'search'), label: 'Rust remote' }, 'https://app.test');
    expect(text).toContain('<b>1 new job for “Rust remote”</b>');
    expect(text).toContain('Acme · Pune');
  });
  it('escapes HTML from the posting and the label', () => {
    const g: AlertGroup = { id: 'a', kind: 'company', label: 'A<b>&Co', jobs: [job(1, { title: '<script>x</script>' })] };
    const [[text]] = groupMessages(g, 'https://app.test');
    expect(text).not.toContain('<script>');
    expect(text).toContain('A&lt;b&gt;&amp;Co');
  });
  it('has no messages for no jobs', () => {
    expect(groupMessages(group('a', 0), 'https://app.test')).toEqual([]);
  });
});

describe('searchWhere', () => {
  it('is null when nothing narrows jobs', () => {
    expect(searchWhere({})).toBeNull();
    expect(searchWhere({ sort: 'recent', include_hidden: true, salary_lpa_min: 10 })).toBeNull();
  });
  it('numbers placeholders from `start` and keeps args in order', () => {
    const w = searchWhere({ q: 'rust, go', company: 'Acme', workplace_type: 'remote', country: 'in,us' }, 3)!;
    expect(w.sql).toContain("search_tsv @@ ((plainto_tsquery('english', $3)) && (plainto_tsquery('english', $4)))");
    expect(w.sql).toContain('LOWER(company) LIKE $5');
    expect(w.sql).toContain('workplace_type = $6');
    expect(w.sql).toContain('country_code = ANY($7::text[])');
    expect(w.args).toEqual(['rust', 'go', '%acme%', 'remote', ['IN', 'US']]);
    expect(w.sql.match(/\$\d+/g)!.length).toBe(w.args.length);
  });
  it('is the search where-builder (rank.ts) with `?` turned into `$n`: synonyms OR-ed inside a word, words ANDed', () => {
    const c = textCond(buildPlan(['k8s python']), [0, 1], 'all');
    let i = 0;
    const w = searchWhere({ q: 'k8s python' })!;
    expect(w.sql).toBe(c.sql.replace(/\?/g, () => `$${++i}`));
    expect(w.args).toEqual(c.params);
    expect(w.args).toContain('kubernetes');
  });
  it('free text is words; a city word also matches the cities column', () => {
    expect(searchWhere({ q: 'react developer pune' })!.sql).toContain('cities && $');
    expect(searchWhere({ q: 'react developer' })!.args).toEqual(['react', 'developer']);
  });
  it('skills and the nl leftovers are search words, not an overlap filter', () => {
    const w = searchWhere({ nl: 'python developer', skills: ['aws', 'docker'] })!;
    expect(w.sql).not.toContain('skills &&');
    expect(w.args).toEqual(expect.arrayContaining(['python', 'developer', 'aws', 'docker']));
  });
  it('match=any ORs the words', () => {
    expect(searchWhere({ q: 'rust,go', match: 'any' })!.sql).toContain("search_tsv @@ (plainto_tsquery('english', $1) || plainto_tsquery('english', $2))");
    expect(searchWhere({ q: 'rust,go' })!.sql).toContain('&&');
  });
  it('escapes LIKE wildcards in company and exclude', () => {
    const w = searchWhere({ company: '100%_co', exclude: 'intern' })!;
    expect(w.args[0]).toBe('%100\\%\\_co%');
    expect(w.sql).toContain('NOT (title ILIKE $2)');
  });
  it('ignores bad values instead of emitting SQL for them', () => {
    expect(searchWhere({ workplace_type: 'moon', country: 'USA' })).toBeNull();
    expect(searchWhere({ location: 'India' })).toBeNull();
  });
  it('takes filters from nl, explicit params winning', () => {
    const w = searchWhere({ nl: 'senior backend engineer remote' })!;
    expect(w.sql).toContain('seniority =');
    expect(w.sql).toContain('workplace_type =');
    const explicit = searchWhere({ nl: 'remote engineer', workplace_type: 'hybrid' })!;
    expect(explicit.args).toContain('hybrid');
    expect(explicit.args).not.toContain('remote');
  });
  it('yoe_min/yoe_max become an overlap test', () => {
    const w = searchWhere({ q: 'java', yoe_min: 2, yoe_max: 5 })!;
    expect(w.sql).toContain('yoe_min IS NULL OR yoe_min <= $2');
    expect(w.args.slice(-2)).toEqual([5, 2]);
  });
});
