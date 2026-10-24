/**
 * Tailoring as an edit plan. The model never rewrites the resume: it sees the base as numbered units (each role's or
 * section's bullets, the summary, the skills) and answers with a small plan of operations on them. The plan is checked
 * against the base here and applied in code, so the result keeps every section, entry and bullet of the base, and the
 * base itself is never modified (callers pass it in and get a copy back).
 *
 * Plan: {"summary": "...", "skills": ["..."], "order": {"<group id>": ["<unit id>", ...]}, "rewrite": {"<unit id>": "..."}}
 *  - order: a permutation within one group; ids it leaves out keep their place after the ones it names. Groups never move.
 *  - rewrite: same facts, the job's wording. Rejected (the original stays) when it drops or adds a number, drops a
 *    named thing the original had (a tool, an employer, an acronym), names something the base never mentions, or
 *    borrows a word from the posting that the base does not use: the posting's words are what a model pads with.
 *  - skills: base skills in a new order, plus skills the base already shows elsewhere (a bullet names Kafka). Every
 *    base skill stays.
 *  - summary: replaces the base summary under the same rules as a rewrite, except that it may leave things out.
 */

export interface Unit { id: string; text: string; fixed?: boolean }
export interface Group { id: string; label: string; units: Unit[] }
export interface Outline { summary: string; summaryFixed?: boolean; skills: string[]; groups: Group[] }
export interface Edit { kind: 'summary' | 'skills' | 'order' | 'rewrite'; where: string; before: string; after: string }
export interface Applied { summary: string; skills: string[]; groups: Group[]; edits: Edit[]; rejected: string[] }

const MAX_SUMMARY = 600;
const MAX_SURFACED_SKILLS = 8;

// A few connecting words the posting and a rewrite share without that being a claim.
const STOP = new Set(('a an and are as at be been by for from has have in into is it its of on or our over that the their '
  + 'this to via was were we will with within you your across using used use per more most new well while who which '
  + 'also both each other than then them they these those such not all any can may must should would able').split(' '));

const TOKEN = /[\p{L}\p{N}](?:[\p{L}\p{N}+#]|[.\-'’](?=[\p{L}\p{N}]))*[+#]*/gu;
const fold = (s: string) => s.normalize('NFKC').toLowerCase();
const stem = (w: string) => w.replace(/(?:ing|ed|es|s)$/u, '') || w;
export const numbersIn = (s: string) => (s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, ''));
const sameSet = (a: string[], b: string[]) => {
  const x = [...a].sort().join('|');
  return x === [...b].sort().join('|');
};

/** Everything the base says, for membership checks: whole tokens, their stems, and their parts (node.js: node, js). */
export function vocabulary(text: string): Set<string> {
  const v = new Set<string>();
  for (const t of fold(text).match(TOKEN) ?? []) {
    v.add(t).add(stem(t));
    for (const p of t.split(/[.\-'’]/)) if (p) v.add(p).add(stem(p));
  }
  return v;
}
const known = (vocab: Set<string>, t: string) => vocab.has(t) || vocab.has(stem(t));

/**
 * The named things in a line: a token with a digit, a + or #, an inner dot (node.js), or a capital letter that does
 * not just start a sentence (TypeScript, AWS, Acme). Returned folded.
 */
export function keyTerms(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(TOKEN)) {
    const t = m[0];
    const sentenceStart = /^[\s\-–—•*(]*$|[.!?:;]\s*$/.test(s.slice(0, m.index));
    const named = /\d|[+#]|\.\p{L}/u.test(t) || /\p{Lu}/u.test(sentenceStart ? t.slice(1) : t);
    if (named) out.push(fold(t));
  }
  return out;
}

/** Why `after` may not replace `before`, or null when it may. `strict`: every named thing and number of `before` stays. */
export function rewriteProblem(before: string, after: string, ctx: { vocab: Set<string>; jd: Set<string>; sourceNumbers: Set<string> }, strict = true): string | null {
  if (!after) return 'empty';
  const nb = numbersIn(before);
  const na = numbersIn(after);
  if (strict && !sameSet(nb, na)) return 'changes a number';
  if (!strict && na.some((n) => !ctx.sourceNumbers.has(n))) return `adds a number (${na.find((n) => !ctx.sourceNumbers.has(n))})`;
  if (strict) {
    const afterVocab = vocabulary(after);
    const lost = keyTerms(before).find((t) => !known(afterVocab, t));
    if (lost) return `drops "${lost}"`;
  }
  const afterTokens = new Set(fold(after).match(TOKEN) ?? []);
  const invented = keyTerms(after).find((t) => !known(ctx.vocab, t));
  if (invented) return `adds "${invented}", which your resume does not mention`;
  const borrowed = [...afterTokens].find((t) => t.length > 2 && !STOP.has(t) && !known(ctx.vocab, t) && known(ctx.jd, t));
  if (borrowed) return `adds "${borrowed}" from the posting, which your resume does not mention`;
  return null;
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const phrase = (s: string) => ` ${fold(s).replace(/[^\p{L}\p{N}+#.]+/gu, ' ').trim()} `;

/**
 * Checks the model's plan against the outline and applies what passes. `source` is everything the candidate's
 * resume and profile say; `jd` is the posting. The outline is not modified.
 */
export function applyPlan(outline: Outline, plan: unknown, ctx: { source: string; jd: string }): Applied {
  const p = asRecord(plan);
  const vocab = vocabulary(ctx.source);
  const checks = { vocab, jd: vocabulary(ctx.jd), sourceNumbers: new Set(numbersIn(ctx.source)) };
  const edits: Edit[] = [];
  const rejected: string[] = [];

  // Summary.
  let summary = outline.summary;
  const proposed = clean(p.summary, MAX_SUMMARY + 200);
  if (proposed && proposed !== summary && !outline.summaryFixed) {
    const tooLong = proposed.length > Math.max(MAX_SUMMARY, Math.round(summary.length * 1.5));
    const why = tooLong ? 'is much longer than yours' : rewriteProblem(summary, proposed, checks, false);
    if (why) rejected.push(`Summary kept as written: the suggestion ${why}.`);
    else {
      edits.push({ kind: 'summary', where: 'Summary', before: summary, after: proposed });
      summary = proposed;
    }
  }

  // Skills: base spellings, then skills the base shows elsewhere; every base skill stays.
  let skills = outline.skills;
  if (Array.isArray(p.skills) && outline.skills.length) {
    const byKey = new Map(outline.skills.map((s) => [phrase(s), s]));
    const sourcePhrase = phrase(ctx.source);
    const picked: string[] = [];
    let surfaced = 0;
    for (const raw of p.skills) {
      const s = clean(raw, 80);
      if (!s) continue;
      const base = byKey.get(phrase(s));
      if (base) picked.push(base);
      else if (sourcePhrase.includes(phrase(s)) && surfaced < MAX_SURFACED_SKILLS) {
        picked.push(s);
        surfaced++;
      } else rejected.push(`Skill not added: ${s} (your resume does not mention it).`);
    }
    const next = [...new Set([...picked, ...outline.skills])];
    if (next.join('|') !== skills.join('|')) {
      edits.push({ kind: 'skills', where: 'Skills', before: skills.join(', '), after: next.join(', ') });
      skills = next;
    }
  }

  // Bullets: rewrites first (by unit id), then each group's order.
  const rewrite = asRecord(p.rewrite);
  const order = asRecord(p.order);
  const groups = outline.groups.map((g) => {
    const units = g.units.map((u) => {
      const text = clean(rewrite[u.id], 1000);
      if (!text || text === u.text) return u;
      const tooLong = text.length > u.text.length * 1.5 + 40;
      const tooShort = text.length < u.text.length * 0.6;
      const why = u.fixed ? 'has formatting that is kept as is'
        : tooLong ? 'is much longer' : tooShort ? 'is much shorter' : rewriteProblem(u.text, text, checks);
      if (why) {
        rejected.push(`${g.label}: kept "${u.text.slice(0, 80)}${u.text.length > 80 ? '…' : ''}" as written: the rewrite ${why}.`);
        return u;
      }
      edits.push({ kind: 'rewrite', where: g.label, before: u.text, after: text });
      return { ...u, text };
    });
    const wanted = Array.isArray(order[g.id]) ? (order[g.id] as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    const byId = new Map(units.map((u) => [u.id, u]));
    const first = [...new Set(wanted)].filter((id) => byId.has(id));
    const ordered = [...first.map((id) => byId.get(id)!), ...units.filter((u) => !first.includes(u.id))];
    if (ordered.some((u, i) => u !== units[i])) {
      edits.push({ kind: 'order', where: g.label, before: units.map((u) => u.text).join('\n'), after: ordered.map((u) => u.text).join('\n') });
    }
    return { ...g, units: ordered };
  });

  return { summary, skills, groups, edits, rejected: rejected.slice(0, 30) };
}

/** One line per edit, for the response's `changes` (and an older web that shows strings). */
export function describeEdit(e: Edit): string {
  if (e.kind === 'summary') return 'Rewrote the summary for this job.';
  if (e.kind === 'skills') return `Skills reordered, most relevant first: ${e.after.split(', ').slice(0, 5).join(', ')}.`;
  if (e.kind === 'order') return `${e.where}: most relevant bullets moved up.`;
  return `${e.where}: reworded "${e.before.slice(0, 60)}${e.before.length > 60 ? '…' : ''}".`;
}

/** The outline as the prompt shows it: ids and text only. */
export const promptOutline = (o: Outline) => ({
  summary: o.summary,
  skills: o.skills,
  groups: o.groups.map((g) => {
    const locked = g.units.filter((u) => u.fixed).map((u) => u.id);
    return { id: g.id, label: g.label, bullets: Object.fromEntries(g.units.map((u) => [u.id, u.text])), ...(locked.length ? { locked } : {}) };
  }),
});
