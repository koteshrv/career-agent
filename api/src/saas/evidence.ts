/**
 * Requirement-to-evidence table and ATS keyword match for one job against one resume.
 *  - atsMatch: deterministic (no model): the posting's skills (skills.json names and aliases) that the resume does or
 *    does not contain. Free; a score only when the posting names at least MIN_KEYWORDS of them.
 *  - parseEvidence: the model's table, checked here. Evidence must be a quote that is really in the resume; a "met"
 *    row whose quote is not found is downgraded to "partial" with no evidence, so a table never shows an invented proof.
 *  - gapSummary: the skill-gap summary, derived from the two above in code.
 */
import skillsData from './skills.json';

export type Status = 'met' | 'partial' | 'missing';
export interface EvidenceRow { requirement: string; importance: 'must' | 'nice'; status: Status; evidence: string; verified: boolean }
export interface AtsMatch { score: number | null; matched: string[]; missing: string[] }

const MIN_KEYWORDS = 3;
const MAX_ROWS = 12;
const fold = (s: string) => s.normalize('NFKC').toLowerCase();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const squash = (s: string) => fold(s).replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim();

// ponytail: names and aliases under 3 characters (C, R, Go, JS) are skipped: they match ordinary text. Add a context rule if it matters.
const SKILLS = (skillsData as { name: string; aliases?: string[] }[]).flatMap((s) => {
  const alts = [s.name, ...(s.aliases ?? [])].map(fold).filter((a) => a.length >= 3).map(esc);
  return alts.length ? [{ name: s.name, re: new RegExp(`(?<![\\p{L}\\p{N}+#])(?:${alts.join('|')})(?![\\p{L}\\p{N}+#])`, 'u') }] : [];
});

export function atsMatch(jd: string, resume: string): AtsMatch {
  const j = fold(jd), r = fold(resume);
  const matched: string[] = [], missing: string[] = [];
  for (const s of SKILLS) if (s.re.test(j)) (s.re.test(r) ? matched : missing).push(s.name);
  // "Kafka" and "Apache Kafka" are two entries: keep the longer name.
  const dedupe = (l: string[]) => l.filter((n) => !l.some((o) => o !== n && fold(o).split(' ').includes(fold(n))));
  matched.splice(0, matched.length, ...dedupe(matched));
  missing.splice(0, missing.length, ...dedupe(missing));
  const total = matched.length + missing.length;
  return { score: total >= MIN_KEYWORDS ? Math.round((matched.length / total) * 100) : null, matched, missing };
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

export function parseEvidence(raw: unknown, resume: string): EvidenceRow[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as any)?.requirements) ? (raw as any).requirements : null;
  if (!list) throw new Error('no requirements');
  const hay = ` ${squash(resume)} `;
  const rows: EvidenceRow[] = [];
  for (const r of list) {
    const requirement = text(r?.requirement, 160);
    if (!requirement) continue;
    let status: Status = r?.status === 'met' || r?.status === 'partial' ? r.status : 'missing';
    let evidence = status === 'missing' ? '' : text(r?.evidence, 240);
    const q = squash(evidence);
    const verified = !!q && hay.includes(` ${q} `);
    if (status !== 'missing' && !verified) { evidence = ''; status = status === 'met' ? 'partial' : status; }
    rows.push({ requirement, importance: r?.importance === 'nice' ? 'nice' : 'must', status, evidence, verified });
    if (rows.length >= MAX_ROWS) break;
  }
  if (!rows.length) throw new Error('no usable requirements');
  return rows;
}

export function gapSummary(rows: EvidenceRow[], ats: AtsMatch) {
  return {
    missing_must: rows.filter((r) => r.importance === 'must' && r.status === 'missing').map((r) => r.requirement),
    partial: rows.filter((r) => r.status === 'partial').map((r) => r.requirement),
    missing_keywords: ats.missing,
  };
}

export const evidencePrompt = (q: { job: object; resume: string }, data: (v: unknown) => string, note: string) => `List what the job posting requires and show, from the candidate's resume, whether each is met.
${note}
For each requirement (at most 10; the must-haves first, then nice-to-haves): importance "must" or "nice"; status "met" (the resume clearly shows it), "partial" (related or weaker experience) or "missing"; and for met or partial, "evidence": a SHORT exact quote copied word for word from the resume (at most 25 words). Never paraphrase the quote, never quote the posting, and never claim a skill the resume does not show: missing is a fine answer.
Job:
${data(q.job)}
Resume:
${data(q.resume)}
Return JSON only: {"requirements":[{"requirement":"at most 12 words","importance":"must","status":"met","evidence":"exact quote"}]}`;
