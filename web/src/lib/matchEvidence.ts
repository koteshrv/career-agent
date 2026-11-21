import type { EvidenceRow, TailorWarning } from './saas/client.ts';

/** Pure helpers for the match-evidence table and the fact-check warnings (no imports with side effects, so node tests run them). */
export function evidenceTotals(rows: EvidenceRow[]) {
  const n = (status: EvidenceRow['status']) => rows.filter((r) => r.status === status).length;
  return { met: n('met'), partial: n('partial'), missing: n('missing'), mustMissing: rows.filter((r) => r.importance === 'must' && r.status === 'missing').length };
}

/** Must-haves first, then by how far from met; the API's order within a group is kept. */
export function sortEvidence(rows: EvidenceRow[]): EvidenceRow[] {
  const rank = (r: EvidenceRow) => (r.importance === 'must' ? 0 : 2) + (r.status === 'missing' ? 0 : r.status === 'partial' ? 0.5 : 1);
  return rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r);
}

export const STATUS_LABEL: Record<EvidenceRow['status'], string> = { met: 'Met', partial: 'Partly', missing: 'Missing' };

/** "62% of this posting's skills are on your resume", or a plain line when the posting names too few to score. */
export const atsLine = (score: number | null) => (score === null ? 'This posting names too few known skills to score.' : `${score}% of the skills this posting names are on your resume.`);

/** Fact-check warnings grouped by where they sit (a role, Summary, Skills), claims deduplicated. */
export function groupWarnings(warnings: TailorWarning[] | undefined): Array<{ where: string; claims: string[] }> {
  const by = new Map<string, Set<string>>();
  for (const w of warnings ?? []) by.set(w.where, (by.get(w.where) ?? new Set()).add(w.claim));
  return [...by].map(([where, claims]) => ({ where, claims: [...claims] }));
}
