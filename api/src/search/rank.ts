/**
 * Free-text job search ranking (pure: no database). The words a user types are never filters: each one is a "unit",
 * a job is scored by how many units it hits and where (title, skills, anywhere), and results are best-first.
 *
 *   plan   = buildPlan(terms)      typed text -> units, each with slots (the word itself, its synonyms, a city column)
 *   SQL    = textCond / flagsSql   retrieval WHERE and the per-candidate hit bitmasks (app.ts runs them)
 *   order  = rankRows              hit bitmasks -> score -> one row per group -> mild company diversity
 *
 * Score, best first: every unit in the title, then in title or skills, then anywhere (full coverage); below that,
 * the more units hit the higher (coverage), then where they hit. Title 10, skills 6, anywhere 3 per unit (a synonym
 * counts 0.85 of that), a whole-phrase hit in the title or text, and a little recency. Whole words only, stemmed:
 * "java" never hits "javascript" (the tsquery is the same one the GIN index uses).
 *
 * The english stemmer folds developer/development, engineer/engineering, manager/management, accountant/accounting. Retrieval
 * keeps the stems (recall), but a title hit only counts as a title hit when the typed word itself is in the title (the
 * literal form, plural allowed: `xm` below); a stem-only title hit is worth an anywhere hit. So "react developer" lists
 * "React Developer" before "Java and React Application Development Manager".
 */
import { companyKey } from '../companyName';
import { CITY_LOOKUP } from './nlquery';
import { KNOWN_PHRASES, synonymsOf } from './synonyms';

export const MAX_UNITS = 8;
export const SYNONYM_WEIGHT = 0.85;
/** A score at or above this is a full-coverage match (every unit hit); partial matches stay below it. */
export const FULL_SCORE = 1000;

const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'in', 'at', 'for', 'to', 'with', 'on', 'by', 'as', 'is', 'are', 'be', 'it', 'we', 'you',
  'our', 'can', 'will', 'not', 'no', 'i', 'job', 'jobs', 'hiring', 'opening', 'openings', 'vacancy', 'vacancies', 'wanted', 'near', 'around']);

export type SlotKind = 'and' | 'phrase' | 'city';
export interface Slot { unit: number; text: string; kind: SlotKind; weight: number; city?: string; /** typed inside double quotes */ quoted?: boolean }
export interface Plan {
  /** What each unit shows as: a typed word, a known phrase ("github actions") or a comma term. */
  units: string[];
  /** Unit i's alternatives: slots with .unit === i. The first of a unit is what was typed. */
  slots: Slot[];
  expanded: { from: string; to: string }[];
  /** The typed words as one phrase, for the adjacency bonus; null for one unit or comma terms. */
  phrase: string | null;
  /** True for plain free text (no commas): units are joined by spaces when shown. */
  free: boolean;
}

const norm = (s: string) => s.toLowerCase().normalize('NFKC').replace(/\s+/g, ' ').trim();
const CITY_PHRASES = [...CITY_LOOKUP.keys()].filter((c) => /\s/.test(c));
const PHRASES = [...KNOWN_PHRASES, ...CITY_PHRASES].sort((a, b) => b.length - a.length).map((p) => ({ text: p, words: p.split(' ') }));

/** Free text -> words (kept whole: "node.js", "c++", ".net"), double-quoted phrases kept whole, known multi-word terms joined, filler words dropped. */
function tokenize(text: string): { text: string; phrase: boolean; quoted?: boolean }[] {
  const quoteRe = /"([^"]*)"/g;
  let match: RegExpExecArray | null;
  let lastIndex = 0;
  const out: { text: string; phrase: boolean; quoted?: boolean }[] = [];

  const addPlain = (slice: string) => {
    if (!slice.trim()) return;
    const toks = norm(slice).split(/[\s,;()/|"']+/).map((t) => t.replace(/^[^\p{L}\p{N}.]+/u, '').replace(/[^\p{L}\p{N}#+]+$/u, '')).filter((t) => t && !STOP.has(t));
    for (let i = 0; i < toks.length;) {
      const p = PHRASES.find((x) => x.words.every((w, k) => toks[i + k] === w));
      if (p) { out.push({ text: p.text, phrase: true }); i += p.words.length; } else out.push({ text: toks[i++], phrase: false });
    }
  };

  while ((match = quoteRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      addPlain(text.slice(lastIndex, match.index));
    }
    lastIndex = quoteRe.lastIndex;

    const inner = match[1];
    const words = norm(inner).split(/[\s,;()/|']+/).map((t) => t.replace(/^[^\p{L}\p{N}.]+/u, '').replace(/[^\p{L}\p{N}#+]+$/u, '')).filter(Boolean).slice(0, 6);
    if (words.length > 0) {
      out.push({ text: words.join(' '), phrase: true, quoted: true });
    }
  }

  if (lastIndex < text.length) {
    addPlain(text.slice(lastIndex));
  }

  return out;
}

/**
 * `terms`: the comma-separated parts of the query. One part = free text: every word is a unit. Several = the web's older
 * keyword chips: each part is a unit (its own words all required for that unit), units are alternatives scored together.
 * `extra`: more units (skills the parser found in `nl=`), always plain units.
 */
export function buildPlan(terms: string[], extra: string[] = []): Plan {
  const free = terms.length === 1;
  const raw: { text: string; phrase: boolean; quoted?: boolean }[] = free ? tokenize(terms[0]) : terms.map((t) => ({ text: norm(t), phrase: false }));
  for (const e of extra) raw.push(...tokenize(e));
  const seen = new Set<string>();
  const units = raw.filter((u) => u.text && !seen.has(u.text) && seen.add(u.text)).slice(0, MAX_UNITS);
  const slots: Slot[] = [], expanded: Plan['expanded'] = [];
  units.forEach((u, i) => {
    slots.push({ unit: i, text: u.text, kind: u.phrase ? 'phrase' : 'and', weight: 1, ...(u.quoted ? { quoted: true } : {}) });
    const city = !u.quoted ? CITY_LOOKUP.get(u.text) : undefined;
    if (city) slots.push({ unit: i, text: u.text, kind: 'city', weight: 1, city });
    if (!u.quoted) {
      for (const s of synonymsOf(u.text)) {
        slots.push({ unit: i, text: s, kind: /\s/.test(s) ? 'phrase' : 'and', weight: SYNONYM_WEIGHT });
        expanded.push({ from: u.text, to: s });
      }
    }
  });
  const allWords = free ? units.flatMap((u) => u.text.split(' ')) : [];
  return { units: units.map((u) => u.text), slots, expanded, phrase: free && allWords.length > 1 ? allWords.join(' ') : null, free };
}

/** The plan without its multi-word synonym phrases: only what was typed and the single-word synonyms. What a cold cache can afford. */
export const cheapPlan = (plan: Plan): Plan => ({ ...plan, slots: plan.slots.filter((s) => s.kind !== 'phrase' || s.weight === 1) });

/**
 * What a search that ran out of time can still afford: the cheap plan with each quoted phrase read as its words (all must match,
 * anywhere). The ranking still puts the adjacent ones first, so the answer is `partial`, not empty.
 */
export const loosePlan = (plan: Plan): Plan => {
  const c = cheapPlan(plan);
  return { ...c, slots: c.slots.map((s) => (s.quoted && s.kind === 'phrase' ? { ...s, kind: 'and' as const } : s)) };
};
export const hasQuoted = (plan: Plan) => plan.slots.some((s) => s.quoted);

// ---- SQL: retrieval ---------------------------------------------------------------------------------------------

export interface Frag { sql: string; params: any[] }
const join = (frags: Frag[], sep: string): Frag => ({ sql: frags.map((f) => f.sql).join(sep), params: frags.flatMap((f) => f.params) });
const tsq = (s: Slot): Frag => ({ sql: `${s.kind === 'phrase' ? 'phraseto_tsquery' : 'plainto_tsquery'}('english', ?)`, params: [s.text] });
const slotsOf = (plan: Plan, u: number) => plan.slots.filter((s) => s.unit === u);
/** A Postgres regex matching `text` as whole words, case-insensitively with ~*: "IN" does not match "Indiana". */
export function locationPattern(text: string): string {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `(^|\\W)${escaped}(\\W|$)`;
}

/**
 * The city filter (`nlf.cities`) as SQL, shared by jobFilter and the Meilisearch post-filter so they cannot disagree. Jobs the
 * enrichment has not reached (no cities yet) fall back to the location text; "No city listed" is the jobs with no city at all
 * (then the text arm is redundant, and dropping it lets the planner use idx_jobs_cities + idx_jobs_visible_nocity). `alsoRemote`: "remote ok".
 */
export function citiesCond(cities: string[], alsoRemote: boolean): { sql: string; params: any[] } {
  const noCity = cities.includes('No city listed');
  const named = cities.filter((c) => c !== 'No city listed');
  const byText = named.length > 0 && !noCity;
  const params: any[] = [];
  if (named.length) params.push(named);
  if (byText) params.push(`(${named.map((c) => locationPattern(c)).join('|')})`);
  return {
    sql: `(${named.length ? `(cities && ?::text[]${byText ? ' OR (cities IS NULL AND location ~* ?)' : ''})` : 'false'}${noCity ? ' OR cities IS NULL' : ''}${alsoRemote ? ` OR workplace_type = 'remote'` : ''})`,
    params,
  };
}

/** Unit u as one tsquery: its word, its synonyms (a city slot is a column, not a word). */
const unitTsq = (plan: Plan, u: number): Frag => join(slotsOf(plan, u).filter((s) => s.kind !== 'city').map(tsq), ' || ');
const cityOf = (plan: Plan, u: number) => slotsOf(plan, u).find((s) => s.kind === 'city')?.city;

/** The literal forms of a typed word that count as "the word itself": it, its plural, its singular. */
export const surfaceForms = (w: string): string[] => [...new Set([w, `${w}s`, w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : ''].filter(Boolean))];
/** Unit slot as a tsquery of the 'simple' config (lower-cased, never stemmed): what a title must literally contain. */
const surfaceTsq = (s: Slot): Frag => s.kind === 'phrase'
  ? { sql: `phraseto_tsquery('simple', ?)`, params: [s.text] }
  : join(surfaceForms(s.text).map((f): Frag => ({ sql: `plainto_tsquery('simple', ?)`, params: [f] })), ' || ');

const COLS = {
  body: 'search_tsv',
  // Exactly the expression of idx_jobs_title_tsv, so the planner can use it.
  title: `to_tsvector('english', coalesce(title, ''))`,
};

/**
 * WHERE for the jobs hit by the units `units` of the plan: 'all' = every one of them (a unit hit by its word, a synonym
 * or its city), 'any' = at least one. scope 'title' = the words must be in the title (a city is still the cities column).
 * The ONE place text conditions are built: the list, the count and every retrieval tier use it.
 */
export function textCond(plan: Plan, units: number[], mode: 'all' | 'any', scope: 'body' | 'title' = 'body'): Frag {
  const col = COLS[scope];
  const cities = units.filter((u) => cityOf(plan, u));
  const parts: Frag[] = [];
  if (mode === 'any') {
    const q = join(units.map((u) => unitTsq(plan, u)), ' || ');
    if (q.sql) parts.push({ sql: `${col} @@ (${q.sql})`, params: q.params });
    for (const u of cities) {
      const city = cityOf(plan, u)!;
      parts.push({ sql: '(cities && ?::text[] OR (cities IS NULL AND location ~* ?))', params: [[city], locationPattern(city)] });
    }
    const any = join(parts, ' OR ');
    return parts.length ? { sql: `(${any.sql})`, params: any.params } : { sql: 'false', params: [] };
  }
  const plain = units.filter((u) => !cityOf(plan, u));
  if (plain.length) {
    const q = join(plain.map((u) => ({ sql: `(${unitTsq(plan, u).sql})`, params: unitTsq(plan, u).params })), ' && ');
    parts.push({ sql: `${col} @@ (${q.sql})`, params: q.params });
  }
  for (const u of cities) {
    const city = cityOf(plan, u)!;
    if (scope === 'title') {
      const q = unitTsq(plan, u);
      parts.push({ sql: `(${col} @@ (${q.sql}) OR cities && ?::text[])`, params: [...q.params, [city]] });
    } else {
      parts.push({ sql: '(cities && ?::text[] OR (cities IS NULL AND location ~* ?))', params: [[city], locationPattern(city)] });
    }
  }
  return parts.length ? join(parts, ' AND ') : { sql: 'true', params: [] };
}

/**
 * The newest k jobs satisfying `cond` among the newest `window` jobs that pass `filterWhere`, as a statement fragment (`SELECT id`).
 * For a common word this reads the recency index a few thousand rows deep instead of sorting every match (a title hit on
 * "engineer" is 150,000 rows). It is the exact newest-k only when it returns k rows: fewer means the window was too shallow.
 * The inner LIMIT stops the planner pushing `cond` below it, so the cost is bounded by `window` whatever the plan.
 */
export const windowTier = (filterWhere: string, cond: string, window: number, k: number): string =>
  `SELECT id FROM (SELECT id, title, cities, COALESCE(posted_at, created_at) AS ts FROM jobs WHERE ${filterWhere}
     ORDER BY COALESCE(posted_at, created_at) DESC NULLS LAST LIMIT ${window}) w WHERE ${cond} ORDER BY ts DESC NULLS LAST LIMIT ${k}`;

/** How many of the newest `sample` filtered rows satisfy `cond` (cheap: the newest rows come off the recency index). */
export const windowHits = (filterWhere: string, cond: string, sample: number): string =>
  `SELECT count(*)::int AS hits FROM (SELECT title, cities FROM jobs WHERE ${filterWhere} ORDER BY COALESCE(posted_at, created_at) DESC NULLS LAST LIMIT ${sample}) w WHERE ${cond}`;

/**
 * How many of the newest filtered rows to scan to expect `k * 1.4` matches, from `hits` found in the newest `sample` (the real
 * density: the planner's estimate is 4-8x low for phrases and synonyms). null when there were none, or the word is too rare for
 * that to be cheap (needs more than `max` rows: the GIN bitmap reads only the matches, the better plan then).
 */
export function windowSize(hits: number, sample: number, k: number, max: number): number | null {
  if (hits < 1) return null;
  const w = Math.ceil((1.4 * k * sample) / hits);
  return w <= max ? Math.max(w, sample) : null;
}

// ---- SQL: per-candidate hit bitmasks ---------------------------------------------------------------------------

/**
 * The FROM-side pieces that give each candidate row (alias j) its hit bitmasks: bit k of tm / sm / am is set when slot k
 * hit in the title / the skills / anywhere (title and skills count as anywhere); xm: slot k's word itself (not only its
 * stem) is in the title; pt / pb: the whole phrase in the title / the text. The queries are built once per statement, not per row. Params belong to `joins`.
 */
export function flagsSql(plan: Plan, a = 'j'): { select: string; joins: string; params: any[] } {
  const params: any[] = [];
  const cols: string[] = [];
  plan.slots.forEach((s, k) => {
    if (s.kind === 'city') { cols.push(`?::text[] AS c${k}`); params.push([s.city]); return; }
    const f = tsq(s), x = surfaceTsq(s);
    cols.push(`${f.sql} AS q${k}`, `${x.sql} AS x${k}`); params.push(...f.params, ...x.params);
  });
  if (plan.phrase) { cols.push(`phraseto_tsquery('english', ?) AS qp`); params.push(plan.phrase); }
  const bit = (expr: string, k: number) => `((${expr})::int << ${k})`;
  const t: string[] = [], s: string[] = [], m: string[] = [], x: string[] = [];
  plan.slots.forEach((sl, k) => {
    if (sl.kind === 'city') {
      const hit = `COALESCE(${a}.cities && q.c${k}, false)`;
      t.push(bit(hit, k)); s.push(bit(hit, k)); m.push(bit(hit, k)); x.push(bit(hit, k));
      return;
    }
    const ti = `COALESCE(d.tt @@ q.q${k}, false)`, si = `COALESCE(d.st @@ q.q${k}, false)`;
    t.push(bit(ti, k)); s.push(bit(si, k)); x.push(bit(`COALESCE(d.tx @@ q.x${k}, false)`, k));
    m.push(bit(`${ti} OR ${si} OR COALESCE(${a}.search_tsv @@ q.q${k}, false)`, k));
  });
  const or = (xs: string[]) => (xs.length ? xs.join(' | ') : '0');
  const select = `${or(t)} AS tm, ${or(s)} AS sm, ${or(m)} AS am, ${or(x)} AS xm` + (plan.phrase
    ? `, COALESCE(d.tt @@ q.qp, false) AS pt, COALESCE(d.tt @@ q.qp OR ${a}.search_tsv @@ q.qp, false) AS pb` : `, false AS pt, false AS pb`);
  const joins = `CROSS JOIN LATERAL (SELECT ${cols.join(', ')}) q
    CROSS JOIN LATERAL (SELECT to_tsvector('english', ${a}.title) AS tt, to_tsvector('simple', ${a}.title) AS tx, to_tsvector('english', array_to_string(${a}.skills, ' ')) AS st) d`;
  return { select, joins, params };
}

// ---- scoring and order -------------------------------------------------------------------------------------------

/** `xm` absent = every title hit is the literal word. */
export interface Cand { id: string; gk: string; company: string; title?: string; location?: string | null; pa: number; tm: number; sm: number; am: number; xm?: number; pt: boolean; pb: boolean }
const PTS = { title: 10, skills: 6, any: 3 };
const DAY = 86_400_000;

/** Per unit: the best level any of its slots hit (title > skills > anywhere), times that slot's weight. */
export function unitHits(plan: Plan, c: Pick<Cand, 'tm' | 'sm' | 'am' | 'xm'>, idf?: number[]) {
  return plan.units.map((_, u) => {
    let pts = 0, title = false, skills = false, any = false;
    plan.slots.forEach((s, k) => {
      if (s.unit !== u) return;
      const b = 1 << k;
      // A title hit by the stem alone ("development" for "developer") is an anywhere hit, not a title hit.
      const t = (c.tm & b) !== 0 && (c.xm === undefined || (c.xm & b) !== 0), sk = (c.sm & b) !== 0, a = (c.am & b) !== 0;
      title ||= t; skills ||= sk; any ||= a;
      const p = t ? PTS.title : sk ? PTS.skills : a ? PTS.any : 0;
      pts = Math.max(pts, p * s.weight * (idf?.[u] ?? 1));
    });
    return { pts, title, ts: title || skills, any: title || skills || any };
  });
}

/**
 * How much each word's hit is worth when only some words match: 1 for a word most jobs have, up to 3 for a rare one, from
 * the per-word job counts (capped at `cap`). "golang rust scala developer" then lists a Rust job above one that only says "developer".
 */
export const rarity = (df: number[], cap: number): number[] => df.map((d) => 1 + 2 * (1 - Math.log1p(Math.min(d, cap)) / Math.log1p(cap)));

/** `idf` (see rarity) only weighs partial matches; full matches keep the fixed weights. */
export function scoreCand(plan: Plan, c: Cand, now = Date.now(), idf?: number[]): number {
  const hits = unitHits(plan, c, idf);
  const n = hits.length, nHit = hits.filter((h) => h.any).length;
  const base = hits.reduce((x, h) => x + h.pts, 0);
  const recency = 2 * Math.max(0, 1 - (now - c.pa) / (90 * DAY));
  if (nHit < n) return nHit * 100 + base + recency;
  const plain = idf ? unitHits(plan, c) : hits; // full matches keep the fixed weights
  const tier = hits.every((h) => h.title) ? 200 : hits.every((h) => h.ts) ? 100 : 0;
  return FULL_SCORE + tier + plain.reduce((x, h) => x + h.pts, 0) + (c.pt ? 50 : c.pb ? 25 : 0) + recency;
}

export const PER_COMPANY_PENALTY = 0.7;
/** The penalty stops growing here, so it can never lift a partial match above a full one or the reverse. */
const MAX_COMPANY_PENALTY = 10;
/** True for a score of a full-coverage match (after the company penalty). */
export const isFull = (score: number) => score >= FULL_SCORE - MAX_COMPANY_PENALTY * PER_COMPANY_PENALTY - 1;

/** Candidates best-first: one row per job group (its best), then each further job of one company ranks a little lower. */
export function rankRows(plan: Plan, rows: Cand[], now = Date.now(), idf?: number[]): { row: Cand; score: number }[] {
  const best = new Map<string, { row: Cand; score: number }>();
  for (const row of rows) {
    const score = scoreCand(plan, row, now, idf);
    const cur = best.get(row.gk);
    if (!cur || score > cur.score || (score === cur.score && row.id < cur.row.id)) best.set(row.gk, { row, score });
  }
  const order = (a: { row: Cand; score: number }, b: { row: Cand; score: number }) => b.score - a.score || b.row.pa - a.row.pa || (a.row.id < b.row.id ? -1 : 1);
  const seen = new Map<string, number>();
  return [...best.values()].sort(order).map((x) => {
    const co = companyKey(x.row.company);
    const n = seen.get(co) ?? 0;
    seen.set(co, n + 1);
    return { ...x, score: x.score - PER_COMPANY_PENALTY * Math.min(n, MAX_COMPANY_PENALTY) };
  }).sort(order);
}

// ---- partial matches and suggestions -----------------------------------------------------------------------------

/** What to try when too few jobs have every word: without the rarest word, and a synonym for a word nothing has. */
export function suggestions(plan: Plan, df: number[]): string[] {
  const show = (units: string[]) => units.join(plan.free ? ' ' : ', ');
  const out: string[] = [];
  if (plan.units.length > 1) {
    let rare = 0;
    df.forEach((d, i) => { if (d <= df[rare]) rare = i; });
    out.push(show(plan.units.filter((_, i) => i !== rare)));
  }
  plan.units.forEach((u, i) => {
    if (df[i] === 0) for (const s of synonymsOf(u)) out.push(show(plan.units.map((x, j) => (j === i ? s : x))));
  });
  return [...new Set(out)].slice(0, 3);
}

const GENERIC_WORDS = new Set([
  'job', 'jobs', 'developer', 'engineer', 'programmer', 'manager', 'lead',
  'analyst', 'consultant', 'specialist', 'senior', 'junior', 'intern',
  'software', 'backend', 'frontend', 'fullstack', 'tech', 'associate',
  'director', 'architect', 'expert', 'executive', 'officer',
]);

/**
 * Selects the strongest units to require in SQL ANDing, while the rest are scored during ranking.
 * Prevents multi-word searches (e.g. "azure apim", "java spring boot") from over-constraining the SQL candidate pool.
 */
export function strongestUnits(plan: Plan): number[] {
  if (plan.units.length <= 1) return plan.units.map((_, i) => i);

  const cityIndices: number[] = [];
  const nonCityIndices: number[] = [];

  plan.units.forEach((_, i) => {
    if (cityOf(plan, i)) {
      cityIndices.push(i);
    } else {
      nonCityIndices.push(i);
    }
  });

  if (nonCityIndices.length === 0) {
    return plan.units.map((_, i) => i);
  }

  const scored = nonCityIndices.map((i) => {
    const text = plan.units[i].toLowerCase();
    const isPhrase = /\s/.test(text) || slotsOf(plan, i).some((s) => s.kind === 'phrase');
    const isGeneric = GENERIC_WORDS.has(text);
    const hasSynonyms = slotsOf(plan, i).some((s) => s.weight < 1);
    let score = text.length;
    if (isPhrase) score += 10;
    if (hasSynonyms) score += 3;
    if (isGeneric) score -= 10;
    return { index: i, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const maxNonCity = scored.length <= 2 ? 1 : 2;
  const chosenNonCity = scored.slice(0, maxNonCity).map((s) => s.index);

  const chosen = new Set([...chosenNonCity, ...cityIndices]);
  return plan.units.map((_, i) => i).filter((i) => chosen.has(i));
}
