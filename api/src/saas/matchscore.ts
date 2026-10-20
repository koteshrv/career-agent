/**
 * An estimated match score, 0-100, with no AI call, for stage 1's candidates. The same formula serves the vector path
 * (with the embedding similarity) and the keyword path (without), so a list looks alike either way:
 *   skills  - the share of the profile's skills that appear, as whole words, in the job's title or text (weight 0.3)
 *   role    - the best overlap between a target role's words and the title's words                       (weight 0.2)
 *   similarity - cosine similarity of the profile and job vectors, scaled so 0.5 -> 0 and 0.8 -> 1   (weight 0.5)
 * A part that does not exist (no skills in the profile, no roles, no vector) is left out and the rest are scaled up.
 * It is a heuristic for ranking and display, not a measurement: the AI score (stage 2) is the real one.
 */
export interface MatchProfile { skills?: string[]; target_roles?: string[] }
export interface MatchJob { title?: string; description?: string }
export interface MatchResult { match: number; skills_matched: number | null; skills_total: number }

const STOP = new Set(['a', 'an', 'and', 'at', 'for', 'in', 'of', 'on', 'the', 'to', 'with', 'or', '-', '&']);
const SIM_LOW = 0.5, SIM_HIGH = 0.8; // gemini-embedding-2 cosine: unrelated text sits near 0.5, a close match near 0.8
const MAX_SKILLS = 40;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9+#.]+/).map((w) => w.replace(/^\.+|\.+$/g, '')).filter((w) => w && !STOP.has(w));

function hasWord(hay: string, needle: string): boolean {
  const n = needle.trim().toLowerCase();
  if (!n) return false;
  return new RegExp(`(?<![a-z0-9])${escapeRe(n)}(?![a-z0-9])`).test(hay);
}

export function matchScore(p: MatchProfile, job: MatchJob, similarity: number | null): MatchResult {
  const title = (job.title ?? '').toLowerCase();
  const hay = `${title} ${(job.description ?? '').toLowerCase()}`;

  const skills = [...new Set((p.skills ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean))].slice(0, MAX_SKILLS);
  const hits = skills.filter((s) => hasWord(hay, s)).length;

  const titleWords = new Set(words(title));
  let role: number | null = null;
  for (const r of p.target_roles ?? []) {
    const rw = words(r);
    if (!rw.length) continue;
    const v = hasWord(title, r) ? 1 : rw.filter((w) => titleWords.has(w)).length / rw.length;
    role = Math.max(role ?? 0, v);
  }

  const parts: [number, number][] = [];
  if (similarity !== null) parts.push([0.5, Math.min(Math.max((similarity - SIM_LOW) / (SIM_HIGH - SIM_LOW), 0), 1)]);
  if (skills.length) parts.push([0.3, hits / skills.length]);
  if (role !== null) parts.push([0.2, role]);
  const weight = parts.reduce((n, [w]) => n + w, 0);
  const match = weight ? Math.round((100 * parts.reduce((n, [w, v]) => n + w * v, 0)) / weight) : 0;
  return { match, skills_matched: skills.length ? hits : null, skills_total: skills.length };
}
