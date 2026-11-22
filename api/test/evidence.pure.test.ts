import { describe, expect, it } from 'vitest';
import { atsMatch, gapSummary, parseEvidence } from '../src/saas/evidence';
import { factCheck, type Edit } from '../src/saas/tailor';

const resume = `Asha Rao. Backend engineer.
Built billing APIs in TypeScript and Postgres at Acme.
Cut p95 latency 40% by adding a Redis cache.
Skills: TypeScript, Postgres, Docker`;
const jd = 'Payments engineer\nMust know TypeScript, Postgres, Kubernetes and Kafka. Nice: Docker.';

describe('atsMatch', () => {
  it('scores the posting skills the resume contains and lists the rest', () => {
    const r = atsMatch(jd, resume);
    expect(r.matched.sort()).toEqual(['Docker', 'PostgreSQL', 'TypeScript']);
    expect(r.missing.sort()).toEqual(['Apache Kafka', 'Kubernetes']);
    expect(r.score).toBe(60);
  });
  it('gives no score for a posting with fewer than 3 known skills', () => {
    expect(atsMatch('Sales manager. Python helpful.', resume).score).toBeNull();
  });
  it('does not match a skill inside a longer word', () => {
    expect(atsMatch('We use Javascripty things, Postgresql, Dockerize it.', 'Docker Postgres').matched).not.toContain('Docker');
  });
});

describe('parseEvidence', () => {
  const row = (o: object) => ({ requirement: 'TypeScript', importance: 'must', status: 'met', evidence: 'Built billing APIs in TypeScript and Postgres', ...o });
  it('keeps a met row whose quote is in the resume', () => {
    const [r] = parseEvidence({ requirements: [row({})] }, resume);
    expect(r).toMatchObject({ status: 'met', verified: true });
  });
  it('matches a quote across case, punctuation and line breaks', () => {
    const [r] = parseEvidence([row({ evidence: 'cut P95 latency 40%\nby adding a redis cache' })], resume);
    expect(r.verified).toBe(true);
  });
  it('downgrades a met row whose quote is invented, and drops the quote', () => {
    const [r] = parseEvidence([row({ evidence: 'Led a team of 12 engineers' })], resume);
    expect(r).toMatchObject({ status: 'partial', evidence: '', verified: false });
  });
  it('clears evidence on a missing row, defaults importance and unknown status', () => {
    const rows = parseEvidence([row({ status: 'missing', importance: 'x' }), row({ requirement: 'Go', status: 'great', evidence: 'Postgres' })], resume);
    expect(rows[0]).toMatchObject({ status: 'missing', evidence: '', importance: 'must' });
    expect(rows[1].status).toBe('missing');
  });
  it('rejects non-lists and empty tables, caps rows', () => {
    expect(() => parseEvidence({ nope: 1 }, resume)).toThrow();
    expect(() => parseEvidence([{ requirement: '' }], resume)).toThrow();
    expect(parseEvidence(Array.from({ length: 30 }, (_, i) => row({ requirement: `r${i}` })), resume)).toHaveLength(12);
  });
  it('summarises the gaps', () => {
    const rows = parseEvidence([row({}), row({ requirement: 'Kafka', status: 'missing' }), row({ requirement: 'AWS', status: 'partial', importance: 'nice', evidence: 'Docker' })], resume);
    expect({ ...gapSummary(rows, atsMatch(jd, resume)), missing_keywords: atsMatch(jd, resume).missing.slice().sort() }).toEqual({ missing_must: ['Kafka'], partial: ['AWS'], missing_keywords: ['Apache Kafka', 'Kubernetes'].sort() });
  });
});

describe('factCheck', () => {
  const ctx = { source: resume, jd };
  const edit = (kind: Edit['kind'], after: string, where = 'Acme'): Edit => ({ kind, where, before: '', after });
  it('passes text that only uses the resume', () => {
    expect(factCheck([edit('rewrite', 'Built billing APIs in TypeScript and Postgres, cutting p95 latency 40%.')], ctx)).toEqual([]);
  });
  it('flags a number the resume never shows', () => {
    const w = factCheck([edit('rewrite', 'Cut p95 latency 65% with a Redis cache.')], ctx);
    expect(w).toEqual([expect.objectContaining({ kind: 'number', claim: '65', where: 'Acme' })]);
  });
  it('flags a tool or employer the resume never names', () => {
    const w = factCheck([edit('rewrite', 'Built billing APIs at Stripe using Kubernetes.')], ctx);
    expect(w.map((x) => x.claim).sort()).toEqual(['kubernetes', 'stripe']);
  });
  it('checks each skill of a skills edit; ordering edits are not text', () => {
    expect(factCheck([edit('skills', 'TypeScript, Kafka, Docker', 'Skills'), edit('order', 'Kafka everywhere')], ctx).map((x) => x.claim)).toEqual(['kafka']);
  });
  it('lets only the summary use the posting title role words', () => {
    expect(factCheck([edit('summary', 'Payments engineer who ships TypeScript.', 'Summary')], ctx)).toEqual([]);
    expect(factCheck([edit('rewrite', 'Built Payments APIs in TypeScript.')], ctx).map((x) => x.claim)).toEqual(['payments']);
  });
});
