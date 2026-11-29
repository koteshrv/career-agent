import { describe, expect, it } from 'vitest';
import { cleanProgress, liveProgress, PROGRESS_STALE_MS, QUEUED_MAX_MS } from '../src/selfhost/progress';

const NOW = Date.parse('2026-11-28T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const RUN = '8f8a5c1e-2b7d-4c51-9a8e-0d6f2c3b4a59';
const stored = (over: Record<string, unknown> = {}) => ({
  run_id: RUN, phase: 'fetching_listings', started_at: ago(90_000), updated_at: ago(1_000), boards_total: 4, boards_done: 1,
  current: [{ board: 'acme', company: 'Acme Robotics', provider: 'greenhouse', phase: 'fetching_descriptions', since: ago(30_000), jobs: 2930, pages_done: 12, pages_total: 300 }],
  jobs_seen: 3000, jobs_new: 40, jobs_expired: 2, errors: 1, events: [{ at: ago(5_000), text: 'Fetched 2,930 jobs from Acme Robotics' }],
  ...over,
});

describe('selfhost crawl progress', () => {
  it('passes the allowlisted fields through and drops everything else', () => {
    const p = cleanProgress(stored({ api_key: 'sk-secret', ai: { key_enc: 'x' }, current: [{ company: 'Acme', provider: 'lever', phase: 'saving', url: 'https://x', token: 't' }] }))!;
    expect(JSON.stringify(p)).not.toMatch(/sk-secret|key_enc|token|https:\/\/x/);
    expect(Object.keys(p).sort()).toEqual(['boards_done', 'boards_total', 'current', 'errors', 'events', 'jobs_expired', 'jobs_new', 'jobs_seen', 'phase', 'run_id', 'started_at', 'updated_at']);
    expect(p.current).toEqual([{ company: 'Acme', provider: 'lever', phase: 'saving', since: null, jobs: null, pages_done: null, pages_total: null }]);
  });

  it('bounds strings, counts and lists; rejects an unknown phase', () => {
    const p = cleanProgress(stored({
      events: Array.from({ length: 30 }, (_, i) => ({ at: 'nope', text: `e${i}\u0007` + 'x'.repeat(500) })),
      jobs_seen: -5, boards_total: 'many', run_id: "x'; drop table", current: Array.from({ length: 50 }, () => ({ company: 'C' })),
    }))!;
    expect(p.events).toHaveLength(10);
    expect(p.events[0].text.startsWith('e20 ')).toBe(true);
    expect(p.events[0].text.length).toBe(200);
    expect(p.events[0].at).toBeNull();
    expect([p.jobs_seen, p.boards_total, p.run_id, p.current.length]).toEqual([0, null, null, 10]);
    expect(cleanProgress(stored({ phase: 'hacking' }))).toBeNull();
    expect(cleanProgress('nope')).toBeNull();
    expect(cleanProgress(null)).toBeNull();
  });

  it('fresh progress shows; stale progress with no running run does not', () => {
    expect(liveProgress(stored(), { running: false, queuedAt: null, now: NOW })?.boards_done).toBe(1);
    const stale = stored({ updated_at: ago(PROGRESS_STALE_MS + 1) });
    expect(liveProgress(stale, { running: false, queuedAt: null, now: NOW })).toBeNull();
    expect(liveProgress(stale, { running: true, queuedAt: null, now: NOW })?.phase).toBe('fetching_listings'); // a run row says it is still going
  });

  it('a waiting request reads as queued; the catalog load only while a request waits', () => {
    expect(liveProgress(null, { running: false, queuedAt: ago(3_000), now: NOW })).toMatchObject({ phase: 'queued', boards_done: 0, current: [], events: [] });
    expect(liveProgress(null, { running: false, queuedAt: ago(QUEUED_MAX_MS + 1), now: NOW })).toBeNull();
    const catalog = { phase: 'loading_catalog', updated_at: ago(1_000), started_at: ago(4_000) };
    expect(liveProgress(catalog, { running: false, queuedAt: null, now: NOW })).toBeNull();
    expect(liveProgress(catalog, { running: false, queuedAt: ago(2_000), now: NOW })?.phase).toBe('loading_catalog');
  });
});
