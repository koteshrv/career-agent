import skillsData from "./skills.json";
/**
 * An estimated match score, 0-100, with no AI call, for stage 1's candidates and the Jobs tab (POST /v1/matches/estimate).
 * Three parts, each 0-1, combined as a weighted mean of the parts that exist:
 *   skills     (0.5) - job-centric: the share of the JOB's skills (structured_metadata tech_stack, required_skills and
 *                      rules.skills) the candidate has. A job without a skills list falls back to the candidate's skills found
 *                      as whole words in the title and text, out of min(profile skills, FALLBACK_SKILLS).
 *   title      (0.3) - the best overlap between a target role's words and the title's words
 *   experience (0.2) - the profile's years against the job's yoe_min/yoe_max
 * Then an experience penalty (EXP_UNDER points per year the job's minimum is above the profile's) and a seniority penalty (up to SENIORITY_MAX points) when the job's level is far from the profile's years: Head/Staff/Lead/
 * Director roles for a 4-year profile, intern/junior roles for a 12-year one (see seniorityPenalty).
 * The embedding similarity is only a bonus of up to SIM_BONUS points on top. A heuristic for ranking and display, not a
 * measurement: the AI score (stage 2) is the real one.
 */
export interface MatchProfile {
  skills?: string[];
  target_roles?: string[];
  total_yoe?: number;
  fresher?: boolean;
  yoe_pref_min?: number;
  yoe_pref_max?: number;
}
export interface MatchJob {
  title?: string; description?: string; skills?: string[]; yoe_min?: number | null; yoe_max?: number | null;
  /** jobs.seniority (migration 0030: intern|entry|mid|senior|lead|director|executive); else the title's words decide. */
  seniority?: string | null;
}
export interface MatchResult {
  match: number; match_label: 'strong' | 'good' | 'fair' | 'low';
  skills_have: string[]; skills_missing: string[]; skills_matched: number | null; skills_total: number;
}

// Tunable constants.
export const W_SKILLS = 0.5, W_TITLE = 0.3, W_EXPERIENCE = 0.2;
export const SIM_BONUS = 10, SIM_LOW = 0.6, SIM_SPAN = 0.2, SIM_NEUTRAL = 0.58; // SIM_NEUTRAL: sim imputed for a job with no embedding = median cosine of 26 fixture profiles vs a 20% sample of 146k prod embeddings (median 0.576, p25 0.54, p75 0.61) // bonus = clamp((sim - SIM_LOW) / SIM_SPAN, 0, 1) * SIM_BONUS
export const LABELS = { strong: 75, good: 60, fair: 40 }; // minimum match for each label; below fair is 'low'
const YOE_BEFORE = 1, YOE_AFTER = 1; // years outside [min, max] that still count as in range
const YOE_OVER_PENALTY = 0.4; // score for a candidate well above the job's maximum
const SENIORITY_UP = 12, SENIORITY_DOWN = 10, SENIORITY_MAX = 36; // points per level above / below the profile's, and the cap
const EXP_UNDER = 6, EXP_UNDER_MAX = 24; // points per year the job's minimum is above the profile's years (the 1-year slack no longer scores full), and the cap
const KNEE = 70, KNEE_SPAN = 15; // scores above KNEE are compressed towards KNEE + KNEE_SPAN (85), so the top keeps its order; fitted to AI labels (docs/ESTIMATE_VALIDATION.md, 2026-11-26)
const FALLBACK_SKILLS = 8, MAX_LISTED = 8, MAX_PROFILE_SKILLS = 40;
// Job lists run to 20-30 skills (the AI's stack plus the rules' list); having SKILL_CAP of them counts as full coverage.
// Tuned on prod: dividing by the whole list put most AI-scored 60-90 jobs at 0-30.
// A flat cap of 6 gave full marks to anyone with 6 of a job's 21 skills, so a broad profile scored ~100 on almost every job:
// the bar now grows with the list: all of up to 6 skills, then one more per 4 extra, at most 10.
export const SKILL_CAP = 10;
export const skillBar = (total: number, cap = SKILL_CAP) => (total <= 6 ? total : Math.min(cap, 6 + Math.floor((total - 6) / 4)));

/** Every number matchScore tunes, so scripts/calibrate-rank-all.ts can test variants offline; production uses KNOBS as is. */
export interface Knobs {
  wSkills: number; wTitle: number; wExperience: number;
  simBonus: number; simLow: number; simSpan: number;
  seniorityUp: number; seniorityDown: number; seniorityMax: number;
  skillCap: number; fallbackSkills: number;
  expUnder: number; expUnderMax: number;
  /** Seniority words (senior, lead, staff...) do not count towards the title part: the seniority penalty already covers them. */
  titleIgnoreLevel: boolean;
}
export const KNOBS: Knobs = {
  wSkills: W_SKILLS, wTitle: W_TITLE, wExperience: W_EXPERIENCE, simBonus: SIM_BONUS, simLow: SIM_LOW, simSpan: SIM_SPAN,
  seniorityUp: SENIORITY_UP, seniorityDown: SENIORITY_DOWN, seniorityMax: SENIORITY_MAX, skillCap: SKILL_CAP, fallbackSkills: FALLBACK_SKILLS, expUnder: EXP_UNDER, expUnderMax: EXP_UNDER_MAX, titleIgnoreLevel: false,
};

interface SkillEntry {
  name: string;
  aliases?: string[];
  type?: string;
}

/** Existing hardcoded alias groups; merged with skills.json. */
const DEFAULT_ALIASES: string[][] = [
  ['go', 'golang'],
  ['kubernetes', 'k8s'],
  ['google cloud', 'gcp', 'google cloud platform'],
  ['aws', 'amazon web services'],
];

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

// Alias -> canonical map and canonical -> all lower-cased spellings group.
const ALIAS_KEY = new Map<string, string>();
const ALIAS_GROUP = new Map<string, string[]>();
/** Canonical keys of skills.json entries typed 'other' (mentoring, leadership, UX design...): never listed as missing. */
const SOFT_KEYS = new Set<string>();

function registerAliasGroup(canonicalName: string, aliases: string[]) {
  const canonical = rawKey(canonicalName);
  if (!canonical) return;

  const group = ALIAS_GROUP.get(canonical) ?? [];
  const seen = new Set(group.map((g) => g.toLowerCase()));

  const lowCanonical = canonicalName.trim().toLowerCase();
  if (lowCanonical && !seen.has(lowCanonical)) {
    seen.add(lowCanonical);
    group.push(lowCanonical);
  }

  if (!ALIAS_KEY.has(canonical)) {
    ALIAS_KEY.set(canonical, canonical);
  }

  for (const alias of aliases) {
    const trimmed = alias.trim();
    if (!trimmed) continue;
    const low = trimmed.toLowerCase();

    // Ambiguous short aliases (e.g. single character like 'c', 'r'):
    // do not map an alias to a different canonical skill if it is a single character.
    if (low.length <= 1 && rawKey(low) !== canonical) {
      continue;
    }

    const rk = rawKey(low);
    if (rk && !ALIAS_KEY.has(rk)) {
      ALIAS_KEY.set(rk, canonical);
    }

    // Keep single-character aliases out of multi-character skill spellings
    if (low.length > 1 || canonical.length <= 1) {
      if (!seen.has(low)) {
        seen.add(low);
        group.push(low);
      }
    }
  }

  ALIAS_GROUP.set(canonical, group);
}

// 1. Merge default 4 ALIASES
for (const g of DEFAULT_ALIASES) {
  registerAliasGroup(g[0], g.slice(1));
}

// 2. Load skills.json
for (const entry of (skillsData as SkillEntry[])) {
  if (entry?.name) {
    registerAliasGroup(entry.name, entry.aliases ?? []);
    if (entry.type === 'other') SOFT_KEYS.add(ALIAS_KEY.get(rawKey(entry.name)) ?? rawKey(entry.name));
  }
}

export const skillKey = (s: string) => ALIAS_KEY.get(rawKey(s)) ?? rawKey(s);
/** A soft or non-technical skill: it still counts towards the score when matched, but is never shown as missing. */
export const isSoftSkill = (s: string) => SOFT_KEYS.has(skillKey(s));

const LEVEL_WORDS = new Set(['senior', 'sr', 'junior', 'jr', 'lead', 'staff', 'principal', 'head', 'associate', 'intern', 'trainee', 'entry', 'mid', 'level', 'i', 'ii', 'iii', 'iv']);
const words = (s: string, ignoreLevel = false) => {
  let t = s.toLowerCase();
  for (const [re, to] of SYNONYMS) t = t.replace(re, to);
  return t.split(/[^a-z0-9+#.]+/).map((w) => w.replace(/^\.+|\.+$/g, '')).filter((w) => w && !STOP.has(w) && !(ignoreLevel && LEVEL_WORDS.has(w)));
};

// One page of For you checks thousands of skill pairs; compiling a RegExp per check took seconds on the Pi.
const WORD_RE = new Map<string, RegExp>();
function hasWord(hay: string, needle: string): boolean {
  const n = needle.trim().toLowerCase();
  if (n === '') return false;
  let re = WORD_RE.get(n);
  if (!re) {
    if (WORD_RE.size >= 5000) WORD_RE.clear(); // ponytail: wholesale clear; an LRU if real traffic churns it
    re = new RegExp(`(?<![a-z0-9+#])${escapeRe(n)}(?![a-z0-9+#])`);
    WORD_RE.set(n, re);
  }
  return re.test(hay);
}
/** The spellings of one skill to look for in free text. */
function spellings(skill: string): string[] {
  const s = skill.trim().toLowerCase();
  if (s.length <= 1) return [s];
  const g = ALIAS_GROUP.get(skillKey(skill)) ?? [];
  return [...new Set([s, ...g, s.replace(/[\s._-]*js$/, '')])].filter((x) => x.length > 1 || x === s);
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
/** Maximum spellings generated per skill to keep SQL query size bounded. */
const MAX_SPELLINGS_PER_SKILL = 30;

export function skillSpellings(parts: string[]): string[] {
  const out = new Set<string>();
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const lowPart = trimmed.toLowerCase();
    // Do not expand an alias that is a single character (e.g. 'c', 'r')
    if (trimmed.length <= 1) {
      out.add(lowPart);
      continue;
    }

    const partSet = new Set<string>();
    const group = ALIAS_GROUP.get(skillKey(trimmed)) ?? [trimmed];
    for (const s of [trimmed, ...group]) {
      const low = s.trim().toLowerCase().replace(/\s+/g, ' ');
      if (low.length <= 1) continue;
      partSet.add(low);
      const w = low.split(/[\s._-]+/).filter(Boolean);
      if (w.length > 1) {
        for (const sep of [' ', '-', '']) {
          const joined = w.join(sep);
          if (joined.length > 1) partSet.add(joined);
        }
      }
      if (w.length === 1 || w[w.length - 1] === 'js') {
        const stem = rawKey(low);
        if (stem.length > 1) {
          for (const v of [stem, `${stem}.js`, `${stem}js`]) {
            if (skillKey(v) === skillKey(low) && v.length > 1) {
              partSet.add(v);
            }
          }
        }
      }
      if (partSet.size >= MAX_SPELLINGS_PER_SKILL) break;
    }

    let count = 0;
    for (const item of partSet) {
      if (count++ >= MAX_SPELLINGS_PER_SKILL) break;
      out.add(item);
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

/**
 * The user's experience range [lo, hi]: preference range when either pref is set (missing side open),
 * else the total years rounded up, minus and plus 1 (4.3 counts as 5: [4, 6]; a fresher is [0, 1]), the same default the web shows.
 * Undefined when neither prefs nor total_yoe/fresher are set.
 */
export function profileYoeRange(p: MatchProfile): [number, number] | undefined {
  if (p.yoe_pref_min !== undefined || p.yoe_pref_max !== undefined) {
    const lo = p.yoe_pref_min ?? 0;
    const hi = p.yoe_pref_max ?? Infinity;
    return [lo, hi];
  }
  const y = p.total_yoe ?? (p.fresher ? 0 : undefined);
  if (y === undefined) return undefined;
  const up = Math.ceil(y);
  return [Math.max(up - 1, 0), up + 1];
}

export function experiencePart(
  yoe: number | [number, number] | undefined,
  min: number | null | undefined,
  max: number | null | undefined
): number | null {
  if (yoe === undefined || ((min ?? null) === null && (max ?? null) === null)) return null;
  const [lo, hi] = Array.isArray(yoe) ? yoe : [yoe, yoe];
  if (min != null && hi < min - YOE_BEFORE) return Math.max(1 - (min - hi) / Math.max(min, 1), 0);
  if (max != null && lo > max + YOE_AFTER) return YOE_OVER_PENALTY;
  return 1;
}

const LEVELS: Record<string, number> = { intern: 0, entry: 1, mid: 2, senior: 3, lead: 4, director: 5, executive: 6 };
/** A job's level 0-6: the seniority column, else words in the title; null when neither says. */
export function jobLevel(title: string, seniority?: string | null): number | null {
  if (seniority && seniority in LEVELS) return LEVELS[seniority];
  const t = title.toLowerCase();
  if (/\b(chief|cto|ceo|cfo|coo)\b/.test(t)) return 6;
  if (/\b(head|director|vp|avp|vice president)\b/.test(t)) return 5;
  if (/\b(staff|principal|lead|architect)\b/.test(t)) return 4;
  if (/\b(senior|sr)\b/.test(t)) return 3;
  if (/\b(intern|interns|internship|trainee)\b/.test(t)) return 0;
  if (/\b(junior|jr|graduate|entry|associate)\b/.test(t)) return 1;
  return null;
}
/** The level a profile's years point at: under 2 entry, 2-4 mid, 5-8 senior, 9-12 lead, more director. */
export const profileLevel = (yoe: number) => (yoe < 2 ? 1 : yoe < 5 ? 2 : yoe < 9 ? 3 : yoe < 13 ? 4 : 5);
/** Points to subtract: above the profile's level/range SENIORITY_UP per level; below it SENIORITY_DOWN per level, for 5+ years only. */
export function seniorityPenalty(
  yoe: number | [number, number] | undefined,
  title: string,
  seniority?: string | null,
  k: Knobs = KNOBS
): number {
  const job = jobLevel(title, seniority);
  if (yoe === undefined || job === null) return 0;
  const [lo, hi] = Array.isArray(yoe) ? yoe : [yoe, yoe];
  const minMe = profileLevel(lo);
  const maxMe = profileLevel(hi);
  if (job >= minMe && job <= maxMe) return 0;
  if (job > maxMe) {
    const gap = job - maxMe;
    return Math.min(gap * k.seniorityUp, k.seniorityMax);
  } else {
    const gap = job - minMe;
    const pts = minMe >= 2 ? -gap * k.seniorityDown : 0;
    return Math.min(pts, k.seniorityMax);
  }
}

/** Points to subtract when the job asks for more years than the profile / range covers (measured from the nearest edge). */
export function experiencePenalty(
  yoe: number | [number, number] | undefined,
  min: number | null | undefined,
  k: Knobs = KNOBS
): number {
  if (yoe === undefined || min == null) return 0;
  const hi = Array.isArray(yoe) ? yoe[1] : yoe;
  return hi >= min ? 0 : Math.min((min - hi) * k.expUnder, k.expUnderMax);
}

/** Raw points -> shown score: unchanged up to KNEE, then a soft ceiling at KNEE + KNEE_SPAN, so strong matches stay ordered instead of all clipping at 100. */
export const spread = (raw: number) => (raw <= KNEE ? raw : KNEE + KNEE_SPAN * (1 - Math.exp(-(raw - KNEE) / KNEE_SPAN)));

export function matchScore(p: MatchProfile, job: MatchJob, similarity: number | null, k: Knobs = KNOBS): MatchResult {
  const title = (job.title ?? '').toLowerCase();
  const hay = `${title} ${(job.description ?? '').toLowerCase()}`;
  const mine = dedupe(p.skills ?? [], MAX_PROFILE_SKILLS);
  const theirs = dedupe(job.skills ?? []);

  let skills: number | null = null, have: string[] = [], missing: string[] = [], matched: number | null = null, total = 0;
  if (theirs.length) {
    const mineKeys = new Set(mine.map(skillKey));
    // Same skill, or one names the other as a whole word ("AWS" and "AWS Lambda", "React" and "React Native").
    const mineLow = mine.map((m) => m.toLowerCase());
    const has = (s: string) => {
      if (mineKeys.has(skillKey(s))) return true;
      const slow = s.toLowerCase();
      // Single-character skills (e.g. 'c', 'r') must not match longer skills via word containment ('c' vs 'c++')
      if (slow.length <= 1) return false;
      return mineLow.some((m) => m.length > 1 && (hasWord(slow, m) || hasWord(m, slow)));
    };
    const hit = theirs.filter(has);
    have = hit; missing = theirs.filter((s) => !has(s) && !isSoftSkill(s));
    matched = hit.length; total = theirs.length; skills = Math.min(matched / skillBar(total, k.skillCap), 1);
  } else if (mine.length) {
    have = mine.filter((s) => spellings(s).some((x) => hasWord(hay, x)));
    total = Math.min(mine.length, k.fallbackSkills); matched = Math.min(have.length, total);
    skills = matched / total;
  }

  const titleWords = new Set(words(title, k.titleIgnoreLevel));
  let role: number | null = null;
  for (const r of p.target_roles ?? []) {
    const rw = words(r, k.titleIgnoreLevel);
    if (!rw.length) continue;
    const v = hasWord(title, r) ? 1 : rw.filter((w) => titleWords.has(w)).length / rw.length;
    role = Math.max(role ?? 0, v);
  }

  const range = profileYoeRange(p);
  const parts: [number, number][] = [];
  if (skills !== null) parts.push([k.wSkills, skills]);
  if (role !== null) parts.push([k.wTitle, role]);
  const exp = experiencePart(range, job.yoe_min, job.yoe_max);
  if (exp !== null) parts.push([k.wExperience, exp]);
  const weight = parts.reduce((n, [w]) => n + w, 0);
  const base = weight ? (100 * parts.reduce((n, [w, v]) => n + w * v, 0)) / weight : 0;
  const bonus = similarity === null ? 0 : Math.min(Math.max((similarity - k.simLow) / k.simSpan, 0), 1) * k.simBonus;
  const penalty = seniorityPenalty(range, title, job.seniority, k);
  const under = experiencePenalty(range, job.yoe_min, k);
  const match = Math.min(Math.max(Math.round(spread(base + bonus) - penalty - under), 0), 99);
  const match_label = match >= LABELS.strong ? 'strong' : match >= LABELS.good ? 'good' : match >= LABELS.fair ? 'fair' : 'low';
  return {
    match, match_label, skills_have: have.slice(0, MAX_LISTED), skills_missing: missing.slice(0, MAX_LISTED),
    skills_matched: matched, skills_total: total,
  };
}
