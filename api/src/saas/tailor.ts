/**
 * Tailoring as an edit plan. The model never rewrites the resume: it sees the base as numbered units (each role's or
 * section's bullets, the summary, the skills) and answers with a small plan of operations on them. The plan is checked
 * against the base here and applied in code, so the result keeps every section, entry and bullet of the base, and the
 * base itself is never modified (callers pass it in and get a copy back).
 *
 * Plan: {"summary": "...", "skills": ["..."], "order": {"<group id>": ["<unit id>", ...]}, "rewrite": {"<unit id>": "..."}}
 *  - order: a permutation within one group; ids it leaves out keep their place after the ones it names. Groups never move.
 *  - rewrite: same facts, the job's wording. Rejected (the original stays) when it drops or adds a number, drops a
 *    named thing the original had (a tool, an employer, an acronym), or names something the base never mentions.
 *    The posting's wording is allowed where the base evidences the same thing (EVIDENCE: "REST APIs" for "built REST
 *    services", "CI/CD" for "Jenkins pipelines", "warehouse" for Snowflake), for plain descriptive words (PLAIN: scalable,
 *    designed, performant; never a title, a leadership claim or a tool), and for near spellings of a base word (Postgres /
 *    PostgreSQL). Any other posting-only word is still rejected: that is what a model pads with.
 *  - skills: base skills in a new order, plus skills the base already shows elsewhere (a bullet names Kafka). Every
 *    base skill stays.
 *  - summary: replaces the base summary under the same rules as a rewrite, except that it may leave things out and may
 *    use the posting title's role wording (Payments Engineer) unless that word is a skill or a seniority.
 *
 * Chat (POST /v1/ai/resume-chat, `{ chat: true, userFacts }`): the same checks, with what the user typed in the chat
 * counted as their own facts, plus three operations tailoring never has:
 *  - remove: ["<unit id>"] drops bullets (a group always keeps at least one);
 *  - add: {"<group id>": ["new bullet"]} appends bullets (ids <group>.n1, .n2, ... which `order` may name), held to the
 *    summary's rules without the role-word allowance: every number and named thing must be the user's own;
 *  - skills: the list as it should read, so a skill may be dropped (a list with no usable skill is ignored).
 */

export interface Unit { id: string; text: string; fixed?: boolean }
export interface Group { id: string; label: string; units: Unit[] }
export interface Outline { summary: string; summaryFixed?: boolean; skills: string[]; groups: Group[] }
export interface Edit { kind: 'summary' | 'skills' | 'order' | 'rewrite' | 'add' | 'remove'; where: string; before: string; after: string }
/** Chat mode: `userFacts` is what the user typed in the chat (never the assistant's turns), counted as their own facts. */
export interface ChatOptions { chat: true; userFacts: string }
/** What the user typed in the chat: their facts for the grounding check. The assistant's turns are never facts. */
export const userFacts = (messages: { role: string; content: string }[]) =>
  messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
export interface Applied { summary: string; skills: string[]; groups: Group[]; edits: Edit[]; rejected: string[] }

import skillsData from './skills.json';

const MAX_SUMMARY = 600;
const MAX_SURFACED_SKILLS = 8;
const MAX_ADDED = 5;
const MAX_BULLET = 500;
const MAX_GROUP = 15; // a role's bullets in src/saas/resume.ts normalizeResume (LIMITS.bullets): more would be cut on the next turn

// A few connecting words the posting and a rewrite share without that being a claim.
const STOP = new Set(('a an and are as at be been by for from has have in into is it its of on or our over that the their '
  + 'this to via was were we will with within you your across using used use per more most new well while who which '
  + 'also both each other than then them they these those such not all any can may must should would able').split(' '));

// Plain descriptive wording a rewrite may take from the posting without the base using it. No tool, title, seniority,
// leadership ("led", "owned", "managed") or soft-skill claim ("stakeholders") belongs here. Matched on the word or its stem.
const PLAIN = new Set(('build built building design designed developed develop implement implemented deliver delivered maintain maintained '
  + 'improve improved optimize optimized optimise optimised scalable reliable robust performant secure efficient production end-to-end '
  + 'high-quality maintainable modern collaborate collaborated collaborating collaborative team teams cross-functional web software '
  + 'application applications system solutions solution features feature product products customers users engineer engineering developer '
  + 'data backend frontend full-stack automate automated').split(' '));

// What the base must already show before a posting word is allowed: [posting words, base words or phrases (any one)].
// One-directional on purpose: Postgres evidences "SQL", "SQL" does not evidence Postgres.
const EVIDENCE: [string[], string[]][] = [
  [['api', 'apis'], ['rest', 'restful', 'endpoint', 'endpoints', 'graphql', 'grpc', 'swagger', 'openapi']],
  [['ui', 'uis', 'interface', 'interfaces'], ['react', 'vue', 'angular', 'svelte', 'html', 'css', 'dashboard', 'dashboards', 'frontend', 'front-end', 'ux']],
  [['services', 'server-side', 'back-end'], ['service', 'services', 'api', 'apis', 'rest', 'endpoint', 'endpoints', 'django', 'flask', 'spring', 'express', 'node.js', 'fastapi', 'server']],
  [['ci', 'cd', 'cicd', 'pipeline', 'pipelines', 'automation'], ['jenkins', 'pipeline', 'pipelines', 'github actions', 'gitlab', 'circleci', 'workflows', 'travis', 'argo', 'ci', 'cd']],
  [['etl', 'elt', 'pipelines', 'pipeline'], ['airflow', 'etl', 'elt', 'pipeline', 'pipelines', 'spark', 'dbt', 'kafka']],
  [['sql', 'database', 'databases', 'relational'], ['postgres', 'postgresql', 'mysql', 'sqlite', 'mariadb', 'oracle', 'mssql', 'snowflake', 'redshift', 'bigquery', 'database']],
  [['warehouse', 'warehousing'], ['snowflake', 'redshift', 'bigquery']],
  [['orchestration', 'orchestrate', 'orchestrated', 'orchestrating'], ['airflow', 'dagster', 'prefect', 'kubernetes', 'ecs']],
  [['observability', 'monitoring', 'alerting'], ['prometheus', 'grafana', 'datadog', 'newrelic', 'cloudwatch', 'alerts', 'monitoring', 'logging']],
  [['code', 'iac'], ['terraform', 'cloudformation', 'ansible', 'pulumi']],
  [['cloud'], ['aws', 'azure', 'gcp', 'ec2', 's3', 'lambda', 'ecs', 'eks', 'gke']],
  [['container', 'containers', 'containerized', 'containerised', 'containerization'], ['docker', 'kubernetes', 'ecs', 'podman']],
  [['performance', 'optimization', 'optimisation', 'speed'], ['latency', 'load', 'faster', 'throughput', 'cut', 'reduced']],
  [['component', 'components', 'library', 'libraries'], ['design system', 'storybook', 'component', 'components']],
  [['quality', 'accuracy', 'reliability'], ['validated', 'validation', 'tests', 'testing', 'cleaned', 'monitoring', 'qa']],
  [['testing', 'tested'], ['jest', 'pytest', 'cypress', 'junit', 'mocha', 'selenium', 'tests', 'test']],
  [['agile', 'scrum'], ['sprint', 'sprints', 'scrum', 'agile', 'jira', 'kanban']],
];
const EVIDENCE_FOR = new Map<string, string[]>();
for (const [terms, ev] of EVIDENCE) for (const t of terms) EVIDENCE_FOR.set(t, [...(EVIDENCE_FOR.get(t) ?? []), ...ev]);

// Role words that are claims in a summary even when the posting's title has them.
const SENIORITY = new Set('senior sr lead principal staff head manager director architect vp chief'.split(' '));
const SKILL_WORDS = new Set((skillsData as { name: string; aliases?: string[] }[]).flatMap((s) => [s.name, ...(s.aliases ?? [])]).map((a) => a.toLowerCase()));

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

export interface Checks { vocab: Set<string>; jd: Set<string>; sourceNumbers: Set<string>; text?: string; title?: Set<string> }

/** Does the base show what the posting word `t` stands for: the word itself, a one-way synonym, or a near spelling of a base word? */
function evidenced(t: string, c: Checks): boolean {
  if (known(c.vocab, t)) return true;
  const ev = EVIDENCE_FOR.get(t) ?? EVIDENCE_FOR.get(stem(t));
  if (ev?.some((e) => (e.includes(' ') ? ` ${c.text ?? ''} `.includes(` ${e} `) : known(c.vocab, e)))) return true;
  if (t.length < 6) return false;
  for (const v of c.vocab) {
    if (v.length < 6) continue;
    let i = 0;
    while (i < t.length && i < v.length && t[i] === v[i]) i++;
    if (i >= 6 && i >= 0.7 * Math.min(t.length, v.length)) return true;
  }
  return false;
}

/**
 * Why `after` may not replace `before`, or null when it may. `strict`: every named thing and number of `before` stays;
 * not strict (the summary): things may be left out, and the posting title's role wording may be used.
 */
export function rewriteProblem(before: string, after: string, ctx: Checks, strict = true, roleWords = !strict): string | null {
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
  const roleWord = (t: string) => roleWords && !!ctx.title?.has(t) && !SENIORITY.has(t) && !SKILL_WORDS.has(t) && !ctx.vocab.has(t);
  const invented = keyTerms(after).find((t) => !evidenced(t, ctx) && !roleWord(t));
  if (invented) return `adds "${invented}", which your resume does not mention`;
  const afterTokens = new Set(fold(after).match(TOKEN) ?? []);
  const borrowed = [...afterTokens].find((t) => t.length > 2 && !STOP.has(t) && !PLAIN.has(t) && !PLAIN.has(stem(t)) && !evidenced(t, ctx) && known(ctx.jd, t) && !roleWord(t));
  if (borrowed) return `adds "${borrowed}" from the posting, which your resume does not mention`;
  return null;
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const phrase = (s: string) => ` ${fold(s).replace(/[^\p{L}\p{N}+#.]+/gu, ' ').trim()} `;

function checksFor(ctx: { source: string; jd: string }): Checks {
  return {
    vocab: vocabulary(ctx.source), jd: vocabulary(ctx.jd), sourceNumbers: new Set(numbersIn(ctx.source)),
    text: phrase(ctx.source.replace(/\.(?=\s|$)/g, ' ')).trim(), title: new Set(fold(ctx.jd.split('\n')[0]).match(TOKEN) ?? []),
  };
}

export interface FactWarning { where: string; claim: string; kind: 'number' | 'term'; reason: string }

/**
 * The fact-check gate: a second, independent pass over the text tailoring PRODUCED (not the plan): every number and
 * named thing (tool, employer, acronym, product) in an edit's `after` must be in the candidate's own source. Flags,
 * never edits. Only the summary may use the posting title's role words (Payments Engineer), as in rewriteProblem.
 */
export function factCheck(edits: Edit[], ctx: { source: string; jd: string }): FactWarning[] {
  const c = checksFor(ctx);
  const out: FactWarning[] = [];
  for (const e of edits) {
    if (e.kind === 'order') continue;
    const parts = e.kind === 'skills' ? e.after.split(', ') : [e.after];
    const seen = new Set<string>();
    for (const text of parts) {
      for (const n of numbersIn(text)) {
        if (!c.sourceNumbers.has(n) && !seen.has(n)) { seen.add(n); out.push({ where: e.where, claim: n, kind: 'number', reason: `The number ${n} is not in your resume.` }); }
      }
      for (const t of keyTerms(e.kind === 'skills' ? `uses ${text}` : text)) { // a lone skill is a name, not a sentence start
        const role = e.kind === 'summary' && !!c.title?.has(t) && !SENIORITY.has(t) && !SKILL_WORDS.has(t) && !c.vocab.has(t);
        if (!seen.has(t) && !evidenced(t, c) && !role && !/^\d/.test(t)) { seen.add(t); out.push({ where: e.where, claim: t, kind: 'term', reason: `"${t}" is not in your resume.` }); }
      }
    }
  }
  return out.slice(0, 30);
}

/**
 * Checks the model's plan against the outline and applies what passes. `source` is everything the candidate's
 * resume and profile say; `jd` is the posting. The outline is not modified.
 */
export function applyPlan(outline: Outline, plan: unknown, ctx: { source: string; jd: string }, opts?: ChatOptions): Applied {
  const p = asRecord(plan);
  const chat = !!opts?.chat;
  if (chat) ctx = { ...ctx, source: `${ctx.source}\n${opts!.userFacts}` };
  const checks = checksFor(ctx);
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
    // Chat reads a sentence's last word too ("add Kubernetes."); tailoring keeps its stricter phrase (ponytail: same quirk there, a skill ending a bullet is not surfaced).
    const sourcePhrase = chat ? ` ${checks.text} ` : phrase(ctx.source);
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
    // Chat: the list as it should read; one with no usable skill ("skills": [""]) changes nothing.
    const next = [...new Set(chat ? picked : [...picked, ...outline.skills])];
    if (next.length && next.join('|') !== skills.join('|')) {
      edits.push({ kind: 'skills', where: 'Skills', before: skills.join(', '), after: next.join(', ') });
      skills = next;
    }
  }

  // Bullets: rewrites first (by unit id), then each group's order.
  const rewrite = asRecord(p.rewrite);
  const order = asRecord(p.order);
  const add = chat ? asRecord(p.add) : {};
  const remove = new Set(chat && Array.isArray(p.remove) ? p.remove.filter((x): x is string => typeof x === 'string') : []);
  let added = 0;
  const groups = outline.groups.map((g) => {
    // Chat: new bullets (checked first, so a group whose bullets are all replaced is not left empty).
    const fresh: Unit[] = [];
    for (const raw of Array.isArray(add[g.id]) ? add[g.id] as unknown[] : []) {
      const text = clean(raw, MAX_BULLET + 1);
      if (!text) continue;
      const why = added >= MAX_ADDED ? `is over the ${MAX_ADDED} new bullets one message may add`
        : text.length > MAX_BULLET ? 'is too long'
        : g.units.length + fresh.length >= MAX_GROUP ? `would put more than ${MAX_GROUP} bullets in this part`
        : g.units.every((u) => u.fixed) ? 'cannot copy the formatting of this part'
        : rewriteProblem('', text, checks, false, false);
      if (why) { rejected.push(`${g.label}: did not add "${text.slice(0, 80)}${text.length > 80 ? '…' : ''}": the new bullet ${why}.`); continue; }
      added++;
      fresh.push({ id: `${g.id}.n${fresh.length + 1}`, text });
      edits.push({ kind: 'add', where: g.label, before: '', after: text });
    }
    let kept = g.units;
    if (g.units.some((u) => remove.has(u.id))) {
      const left = g.units.filter((u) => !remove.has(u.id));
      if (!left.length && !fresh.length) rejected.push(`${g.label}: bullets kept: a part keeps at least one bullet.`);
      else {
        for (const u of g.units) if (remove.has(u.id)) edits.push({ kind: 'remove', where: g.label, before: u.text, after: '' });
        kept = left;
      }
    }
    const units = [...kept.map((u) => {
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
    }), ...fresh];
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
  if (e.kind === 'skills') {
    const after = new Set(e.after.split(', '));
    const dropped = e.before.split(', ').filter((s) => s && !after.has(s));
    if (dropped.length) return `Skills updated, removed: ${dropped.slice(0, 5).join(', ')}.`;
    return `Skills reordered, most relevant first: ${e.after.split(', ').slice(0, 5).join(', ')}.`;
  }
  if (e.kind === 'order') return `${e.where}: most relevant bullets moved up.`;
  if (e.kind === 'add') return `${e.where}: added "${e.after.slice(0, 60)}${e.after.length > 60 ? '…' : ''}".`;
  if (e.kind === 'remove') return `${e.where}: removed "${e.before.slice(0, 60)}${e.before.length > 60 ? '…' : ''}".`;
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
