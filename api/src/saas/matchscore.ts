/**
 * An estimated match score, 0-100, with no AI call, for stage 1's candidates and the Jobs tab (POST /v1/matches/estimate).
 * Three parts, each 0-1, combined as a weighted mean of the parts that exist:
 *   skills     (0.5) - job-centric: the share of the JOB's skills (structured_metadata tech_stack, required_skills and
 *                      rules.skills) the candidate has. A job without a skills list falls back to the candidate's skills found
 *                      as whole words in the title and text, out of min(profile skills, FALLBACK_SKILLS).
 *   title      (0.3) - the best overlap between a target role's words and the title's words
 *   experience (0.2) - the profile's years against the job's yoe_min/yoe_max
 * The embedding similarity is only a bonus of up to SIM_BONUS points on top. A heuristic for ranking and display, not a
 * measurement: the AI score (stage 2) is the real one.
 */
export interface MatchProfile { skills?: string[]; target_roles?: string[]; total_yoe?: number; fresher?: boolean }
export interface MatchJob { title?: string; description?: string; skills?: string[]; yoe_min?: number | null; yoe_max?: number | null }
export interface MatchResult {
  match: number; match_label: 'strong' | 'good' | 'fair' | 'low';
  skills_have: string[]; skills_missing: string[]; skills_matched: number | null; skills_total: number;
}

// Tunable constants.
export const W_SKILLS = 0.5, W_TITLE = 0.3, W_EXPERIENCE = 0.2;
export const SIM_BONUS = 10, SIM_LOW = 0.6, SIM_SPAN = 0.2; // bonus = clamp((sim - SIM_LOW) / SIM_SPAN, 0, 1) * SIM_BONUS
export const LABELS = { strong: 75, good: 60, fair: 40 }; // minimum match for each label; below fair is 'low'
const YOE_BEFORE = 1, YOE_AFTER = 2; // years outside [min, max] that still count as in range
const YOE_OVER_PENALTY = 0.6; // score for a candidate well above the job's maximum
const FALLBACK_SKILLS = 8, MAX_LISTED = 8, MAX_PROFILE_SKILLS = 40;
// Job lists run to 20-30 skills (the AI's stack plus the rules' list); having SKILL_CAP of them counts as full coverage.
// Tuned on prod: dividing by the whole list put most AI-scored 60-90 jobs at 0-30.
export const SKILL_CAP = 6;

/** Spellings treated as one skill; the first is shown. Compared after key() normalisation. */
const ALIASES = [['go', 'golang'], ['kubernetes', 'k8s'], ['google cloud', 'gcp', 'google cloud platform'], ['aws', 'amazon web services']];
/** Title words that mean the same, rewritten to the short form before comparing. */
const SYNONYMS: [RegExp, string][] = [
  [/\bmachine learning\b/g, 'ml'], [/\bartificial intelligence\b/g, 'ai'], [/\bsite reliability\b/g, 'sre'],
  [/\bsoftware engineers?\b/g, 'swe'], [/\bdevelopers?\b/g, 'dev'], [/\bmanagers?\b/g, 'mgr'],
];
const STOP = new Set(['a', 'an', 'and', 'at', 'for', 'in', 'of', 'on', 'the', 'to', 'with', 'or', '-', '&']);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "Node.js", "nodejs" and "node" -> "node": case, dots/spaces/hyphens and a "js" suffix do not matter. */
const rawKey = (s: string) => {
  const k = s.toLowerCase().replace(/[\s._-]+/g, '');
  return k.length > 3 && k.endsWith('js') ? k.slice(0, -2) : k;
};
const ALIAS_KEY = new Map(ALIASES.flatMap((g) => g.map((s) => [rawKey(s), rawKey(g[0])] as const)));
export const skillKey = (s: string) => ALIAS_KEY.get(rawKey(s)) ?? rawKey(s);

const words = (s: string) => {
  let t = s.toLowerCase();
  for (const [re, to] of SYNONYMS) t = t.replace(re, to);
  return t.split(/[^a-z0-9+#.]+/).map((w) => w.replace(/^\.+|\.+$/g, '')).filter((w) => w && !STOP.has(w));
};

function hasWord(hay: string, needle: string): boolean {
  const n = needle.trim().toLowerCase();
  return n !== '' && new RegExp(`(?<![a-z0-9])${escapeRe(n)}(?![a-z0-9])`).test(hay);
}
/** The spellings of one skill to look for in free text. */
function spellings(skill: string): string[] {
  const g = ALIASES.find((a) => a.some((x) => skillKey(x) === skillKey(skill)));
  const s = skill.trim().toLowerCase();
  return [...new Set([s, ...(g ?? []), s.replace(/[\s._-]*js$/, '')])].filter((x) => x.length > 1 || x === s);
}

const dedupe = (list: string[], limit?: number) => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of list) {
    const k = skillKey(s);
    if (k && !seen.has(k)) { seen.add(k); out.push(s.trim()); }
  }
  return limit ? out.slice(0, limit) : out;
};

/** A profile's skills one per entry: "AWS (ECS, Lambda)" -> AWS, ECS, Lambda; "CI/CD" -> CI/CD, CI, CD. Deduped by skillKey. */
export const skillParts = (skills: string[]) =>
  dedupe(skills.flatMap((s) => s.split(/[(),;|]/)).flatMap((s) => (s.includes('/') ? [s, ...s.split('/')] : [s])).filter((s) => s.trim()));

/**
 * The spellings jobs.skills (migration 0030: lower-cased, trimmed) may hold for these skills, for stage 1's
 * `j.skills && $spellings`: each skill's alias group, and the separator and ".js" forms skillKey treats as one skill
 * ("spring boot", "spring-boot", "springboot"; "node", "node.js", "nodejs").
 * ponytail: exact strings only, so matchScore's containment ("AWS" in "AWS Lambda") is not retrieved here; a job naming
 * only the longer form is still found by its title or its other skills.
 */
export function skillSpellings(parts: string[]): string[] {
  const out = new Set<string>();
  for (const part of parts) {
    const group = ALIASES.find((g) => g.some((x) => skillKey(x) === skillKey(part))) ?? [];
    for (const s of [part, ...group]) {
      const low = s.trim().toLowerCase().replace(/\s+/g, ' ');
      out.add(low);
      const w = low.split(/[\s._-]+/).filter(Boolean);
      if (w.length > 1) for (const sep of [' ', '-', '']) out.add(w.join(sep));
      if (w.length === 1 || w[w.length - 1] === 'js') {
        const stem = rawKey(low); // "node.js", "nodejs" -> "node"
        for (const v of [stem, `${stem}.js`, `${stem}js`]) if (skillKey(v) === skillKey(low)) out.add(v);
      }
    }
  }
  return [...out];
}

/** A job's skills from structured_metadata: tech_stack, required_skills and the seeder's rules.skills, deduped. */
export function jobSkills(meta: any): string[] {
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);
  return dedupe([...strs(meta?.tech_stack), ...strs(meta?.required_skills), ...strs(meta?.rules?.skills)]);
}
/** A job's years from structured_metadata: the AI's field, else the seeder's rule-based one (as stage 1's yoeSql). */
export function jobYears(meta: any): { yoe_min: number | null; yoe_max: number | null } {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    yoe_min: num(meta?.yoe_min) ?? num(meta?.rules?.yoe_min),
    yoe_max: num(meta?.yoe_max) ?? num(meta?.rules?.yoe_max),
  };
}

function experiencePart(yoe: number | undefined, min: number | null | undefined, max: number | null | undefined): number | null {
  if (yoe === undefined || ((min ?? null) === null && (max ?? null) === null)) return null;
  if (min != null && yoe < min - YOE_BEFORE) return Math.max(1 - (min - yoe) / Math.max(min, 1), 0);
  if (max != null && yoe > max + YOE_AFTER) return YOE_OVER_PENALTY;
  return 1;
}

export function matchScore(p: MatchProfile, job: MatchJob, similarity: number | null): MatchResult {
  const title = (job.title ?? '').toLowerCase();
  const hay = `${title} ${(job.description ?? '').toLowerCase()}`;
  const mine = dedupe(p.skills ?? [], MAX_PROFILE_SKILLS);
  const theirs = dedupe(job.skills ?? []);

  let skills: number | null = null, have: string[] = [], missing: string[] = [], matched: number | null = null, total = 0;
  if (theirs.length) {
    const mineKeys = new Set(mine.map(skillKey));
    // Same skill, or one names the other as a whole word ("AWS" and "AWS Lambda", "React" and "React Native").
    const mineLow = mine.map((m) => m.toLowerCase());
    const has = (s: string) => mineKeys.has(skillKey(s)) || mineLow.some((m) => hasWord(s.toLowerCase(), m) || hasWord(m, s.toLowerCase()));
    const hit = theirs.filter(has);
    have = hit; missing = theirs.filter((s) => !has(s));
    matched = hit.length; total = theirs.length; skills = Math.min(matched / Math.min(total, SKILL_CAP), 1);
  } else if (mine.length) {
    have = mine.filter((s) => spellings(s).some((x) => hasWord(hay, x)));
    total = Math.min(mine.length, FALLBACK_SKILLS); matched = Math.min(have.length, total);
    skills = matched / total;
  }

  const titleWords = new Set(words(title));
  let role: number | null = null;
  for (const r of p.target_roles ?? []) {
    const rw = words(r);
    if (!rw.length) continue;
    const v = hasWord(title, r) ? 1 : rw.filter((w) => titleWords.has(w)).length / rw.length;
    role = Math.max(role ?? 0, v);
  }

  const parts: [number, number][] = [];
  if (skills !== null) parts.push([W_SKILLS, skills]);
  if (role !== null) parts.push([W_TITLE, role]);
  const exp = experiencePart(p.total_yoe ?? (p.fresher ? 0 : undefined), job.yoe_min, job.yoe_max);
  if (exp !== null) parts.push([W_EXPERIENCE, exp]);
  const weight = parts.reduce((n, [w]) => n + w, 0);
  const base = weight ? (100 * parts.reduce((n, [w, v]) => n + w * v, 0)) / weight : 0;
  const bonus = similarity === null ? 0 : Math.min(Math.max((similarity - SIM_LOW) / SIM_SPAN, 0), 1) * SIM_BONUS;
  const match = Math.min(Math.max(Math.round(base + bonus), 0), 100);
  const match_label = match >= LABELS.strong ? 'strong' : match >= LABELS.good ? 'good' : match >= LABELS.fair ? 'fair' : 'low';
  return {
    match, match_label, skills_have: have.slice(0, MAX_LISTED), skills_missing: missing.slice(0, MAX_LISTED),
    skills_matched: matched, skills_total: total,
  };
}
