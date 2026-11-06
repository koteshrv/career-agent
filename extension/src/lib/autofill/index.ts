import { CandidateProfile, AutofillResult, JobDetails, SavedAnswer } from '../../types';
import { attachResume, type ResumeSource } from './extras';
import { clearMarks, buildFillReport, markAIMapped } from './report';
import { isGreenhousePage } from '../extractors/greenhouse';
import { isLeverPage } from '../extractors/lever';
import { isAshbyPage } from '../extractors/ashby';
import { extractJobDetails } from '../extractors';
import { autofillGreenhouse } from './greenhouse';
import { autofillLever } from './lever';
import { autofillAshby } from './ashby';
import { autofillGeneric } from './generic';
import { fillQuestions, answerFor, type FillContext } from './profile-fields';
import { applyAnswer, collectQuestions, isEmptyQuestion, type Question, type Answer } from './fields';
import { isAIMappableKey, canonicalKey, isConsentOptions } from './canonical';
import { countryOf } from './geo';
import { normalizeQuestion } from '../answers';
import { mapLabelsWithAI, draftAnswer, aiRequestsSent, type DraftResult } from '../ai-client';
import { buildFieldReports, describe, cleanPath } from './fieldreport';
import { detectPlatform } from './platform';
import { setNativeValue } from './helpers';

/** Never sent to the AI mapper: identity numbers, demographics, consent, relocation, "how did you hear". */
const SENSITIVE = /aadhaa?r|\bpan\b|passport|\bssn\b|social security|national id|date of birth|\bdob\b|marital|religion|\bcaste\b|gender|\bsex\b|\brace\b|ethnic|veteran|disabilit|orientation|consent|privacy|\bagree|relocat|how did you (hear|find|learn)|where did you (hear|find|learn)/i;

/** One field the rules could not place, as autofill describes it to a mapper. */
export interface AIMapField {
  label: string;
  kind: string;
  options?: string[];
}

/**
 * The CareerAgent API's mapping (ai-client → background → /v1/ai/autofill-map), as one key per field: `unknown` and
 * `eeo` become null (EEO stays local), a label the reply leaves out stays undefined (not answered, not cached).
 */
export async function mapWithBackend(fields: AIMapField[], platform?: string): Promise<Array<string | null | undefined>> {
  const res = await mapLabelsWithAI(fields.map((f) => ({ label: f.label, type: f.kind, ...(f.options?.length ? { options: f.options } : {}) })), platform);
  const byLabel = new Map((Array.isArray(res) ? res : []).map((m) => [String(m.label), String(m.key)]));
  return fields.map((f) => {
    const k = byLabel.get(f.label.slice(0, 300));
    return k === undefined ? undefined : k === 'unknown' || k === 'eeo' ? null : k;
  });
}

export interface AutofillExtras {
  answers?: Record<string, SavedAnswer>;
  /** The resume to attach: the stored PDF, a Blob, or a URL to fetch it from. */
  resume?: ResumeSource | null;
  /** The job this form applies to (pipeline record or the posting), for its country and company. */
  job?: Pick<JobDetails, 'company' | 'location'> | null;
  /** Cached AI mappings, normalized label → canonical key ("" = none fits). */
  labelKeys?: Record<string, string>;
  /** Drafts an answer to a required free-text question (/v1/ai/draft-answer); left out when AI is not available. */
  draft?: (question: string, job: { title: string; company: string; excerpt: string }, opts?: { maxWords?: number }) => Promise<DraftResult>;
  /** The AI label mapper; tests pass their own. */
  mapLabels?: (fields: AIMapField[], platform?: string) => Promise<Array<string | null | undefined>>;
}

/** The job's country and company, from the job record, else the page itself. */
function jobContext(url: string, doc: Document, job: AutofillExtras['job']): Pick<FillContext, 'jobCountry' | 'company'> {
  let j = job ?? null;
  if (!j?.location || !j.company) {
    try {
      const page = extractJobDetails(url, doc);
      j = { company: j?.company || page?.company || '', location: j?.location || page?.location || '' };
    } catch {}
  }
  let jobCountry = countryOf(j?.location);
  // An application page often carries no location. A work-authorization question that names one country says it:
  // "Are you authorized to work in the United States?" also settles "Will you require sponsorship?" beside it.
  if (!jobCountry) {
    const named = new Set<string>();
    for (const l of Array.from(doc.querySelectorAll('label, legend, [class*="label" i], [class*="question" i]'))) {
      const t = (l.textContent || '').replace(/\s+/g, ' ').trim();
      const k = t.length < 300 ? canonicalKey(t) : null;
      const c = k === 'workAuthorization' || k === 'requiresSponsorship' ? countryOf(t) : null;
      if (c) named.add(c);
    }
    if (named.size === 1) jobCountry = [...named][0];
  }
  return { jobCountry, company: j?.company || '' };
}

/**
 * After the rules and the answer bank: the questions no rule knows go to the AI mapping once per form (labels it
 * mapped before come from the cache). Each returned key is answered from the profile or the bank, never invented;
 * what it fills is outlined differently with a "Mapped by AI, check" tooltip.
 */
async function fillByAIMapping(
  unmapped: Question[],
  p: CandidateProfile,
  ctx: FillContext,
  mapLabels: NonNullable<AutofillExtras['mapLabels']>,
  known: Record<string, string> = {},
  platform = '',
): Promise<{ filled: Record<string, string>; learned: Record<string, string>; resolved: Array<{ q: Question; key: string }> }> {
  const out: Record<string, string> = {};
  const learned: Record<string, string> = {};
  const resolved: Array<{ q: Question; key: string }> = [];
  // Only what no rule knows, one batched call. Sensitive questions never go (the rules already hold them back as
  // `user`/`consent`/`eeo`; this is the backstop if a rule ever slips).
  unmapped = unmapped.filter((q) => !SENSITIVE.test(q.label) && !isConsentOptions(q.options));
  if (!unmapped.length) return { filled: out, learned, resolved };
  let cache = known;
  const norm = unmapped.map((q) => normalizeQuestion(q.label));
  const ask = unmapped.filter((_q, i) => !(norm[i] in cache));
  if (ask.length) {
    let keys: Array<string | null | undefined> = [];
    try {
      keys = await mapLabels(ask.map((q) => ({ label: q.label, kind: q.kind, ...(q.options.length ? { options: q.options } : {}) })), platform);
    } catch {}
    ask.forEach((q, i) => {
      if (i >= keys.length || keys[i] === undefined) return;
      learned[normalizeQuestion(q.label)] = isAIMappableKey(keys[i]) ? keys[i]! : '';
    });
    cache = { ...cache, ...learned };
  }
  for (let i = 0; i < unmapped.length; i++) {
    const key = cache[norm[i]];
    if (!key) continue;
    const q = unmapped[i];
    const hit = answerFor(q, key, p, ctx);
    if (!hit) continue;
    const set = applyAnswer(q, hit.a);
    const value = set instanceof Promise ? await set : set;
    if (!value) continue;
    // The control applyAnswer picked (a radio group's or button row's chosen option), not just the group's first one.
    const picked = q.controls.filter((c) => c.hasAttribute('data-careeragent-filled'));
    (picked.length ? picked : [q.el]).forEach(markAIMapped);
    out[q.label.slice(0, 60)] = value;
    resolved.push({ q, key });
  }
  return { filled: out, learned, resolved };
}

const MULTI_STEP = new Set(['workday', 'oracle', 'successfactors', 'icims', 'taleo', 'phenom', 'darwinbox', 'peoplestrong', 'smartrecruiters', 'csod', 'eightfold', 'avature']);

/** How many required free-text questions one autofill drafts: each is an AI call on the user's allowance. */
const MAX_DRAFTS = 8;
/** Required dropdowns, radios and Yes/No rows the rules and the mapper left empty: one short AI answer each, picked from the options. */
const MAX_CHOICES = 30;
const CHOICE_KINDS = new Set(['select', 'radio', 'buttons', 'combobox', 'dropdown']);

/** The backend's drafter, for the content script. */
export const draftWithBackend: NonNullable<AutofillExtras['draft']> = (question, job, opts) => draftAnswer(question, job, opts);

const SKIP_CHOICE = /true or false|\bfounded\b|headquarter|\bCEO\b|phone|mobile|country code|dial/i;
const OPT_CAP = 110;

/**
 * Dropdowns, radios and Yes/No rows nothing else filled: ONE AI request for all of them (the account pays per request),
 * split only when the list outgrows the 2000-character question limit. The reply is one `n=answer` line per question.
 */
async function fillChoices(doc: Document, url: string, draft: NonNullable<AutofillExtras['draft']>, out: Record<string, string>): Promise<number> {
  const qs = collectQuestions(doc).filter((q) => {
    if (!CHOICE_KINDS.has(q.kind) || !q.label || !isEmptyQuestion(q) || SENSITIVE.test(q.label) || isConsentOptions(q.options) || SKIP_CHOICE.test(q.label)) return false;
    const k = canonicalKey(q.label);
    return !(k === 'consent' || k === 'user' || k?.startsWith('eeo:'));
  }).slice(0, MAX_CHOICES);
  if (!qs.length) return 0;
  let d: Partial<JobDetails> | null = null;
  try { d = extractJobDetails(url, doc); } catch {}
  const job = { title: d?.title || 'Position', company: d?.company || doc.title || 'Company', excerpt: (d?.description || '').slice(0, 1500) };
  const line = (q: Question, i: number) => {
    const opts = q.options.length ? ` [${q.options.join(' | ').slice(0, OPT_CAP)}]` : ' [Yes/No or a short answer]';
    return `${i + 1}. ${q.label.replace(/\s*\*\s*$/, '').slice(0, 150)}${opts}`;
  };
  const head = 'Answer each numbered question for me from my profile and resume. Reply with exactly one line per question, "<number>=<answer>". Where options are listed copy one option exactly; for yes/no use Yes or No; write ? when my profile does not say. No other text.\n';
  const batches: Question[][] = [];
  let cur: Question[] = [], len = head.length;
  qs.forEach((q) => {
    const n = line(q, cur.length).length + 1;
    if (cur.length && len + n > 1950) { batches.push(cur); cur = []; len = head.length; }
    cur.push(q); len += n;
  });
  if (cur.length) batches.push(cur);
  let done = 0;
  for (const batch of batches) {
    let reply = '';
    try { reply = (await draft(head + batch.map(line).join('\n'), job, { maxWords: 150 })).answer; } catch { break; }
    const ans = new Map<number, string>();
    for (const l of reply.split('\n')) { const m = /^\s*(\d+)\s*[=:.)-]\s*(.+?)\s*$/.exec(l); if (m) ans.set(+m[1], m[2].replace(/[*"]/g, '').trim()); }
    for (let i = 0; i < batch.length; i++) {
      const r = ans.get(i + 1);
      if (!r || r === '?') continue;
      const q = batch[i];
      const a: Answer = /^yes\b/i.test(r) ? { text: 'Yes', yes: true } : /^no\b/i.test(r) ? { text: 'No', yes: false } : { text: r };
      const set = applyAnswer(q, a);
      const value = set instanceof Promise ? await set : set;
      if (!value) continue;
      const hit = q.controls.filter((c) => c.hasAttribute('data-careeragent-filled'));
      (hit.length ? hit : [q.el]).forEach(markAIMapped);
      out[q.label.slice(0, 60)] = value;
      done++;
    }
  }
  return done;
}

/**
 * Required free-text questions ("Why do you want to work here?") get a draft from the account's AI, from the profile and
 * resume only, marked "AI draft, review". Dropdowns and Yes/No questions (required or not) the rules could not answer get one short AI answer picked from the options (about the candidate only, never consent, EEO or personal data).
 */
async function fillByDraft(doc: Document, url: string, draft: NonNullable<AutofillExtras['draft']>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  let job: { title: string; company: string; excerpt: string } | null = null;
  const choices = await fillChoices(doc, url, draft, out);
  for (const q of collectQuestions(doc)) {
    if (q.kind !== 'textarea' && CHOICE_KINDS.has(q.kind)) continue;
    if (Object.keys(out).length >= MAX_DRAFTS + choices) break;
    if (q.kind !== 'textarea' || !q.label || !isEmptyQuestion(q)) continue;
    const key = canonicalKey(q.label);
    if (key === 'consent' || key === 'user' || key?.startsWith('eeo:') || /cover letter|additional (information|comments)|anything else/i.test(q.label)) continue;
    if (!job) {
      let d: Partial<JobDetails> | null = null;
      try { d = extractJobDetails(url, doc); } catch {}
      job = { title: d?.title || 'Position', company: d?.company || doc.title || 'Company', excerpt: (d?.description || '').slice(0, 1500) };
    }
    try {
      const r = await draft(q.label.replace(/\s*\*\s*$/, ''), job);
      if (!r.answer.trim()) continue;
      setNativeValue(q.el as HTMLTextAreaElement, r.answer.trim());
      markAIMapped(q.el);
      q.el.setAttribute('title', 'Drafted by AI from your profile and resume. Read it and edit before you submit.');
      out[q.label.slice(0, 60)] = r.answer.trim().slice(0, 60);
    } catch {
      break; // out of allowance, signed out or offline: the same answer for the next question
    }
  }
  return out;
}

/** Executes ATS autofill for the current page. */
export async function executeAutofill(
  profile: CandidateProfile,
  url: string = window.location.href,
  doc: Document = document,
  extras: AutofillExtras = {}
): Promise<AutofillResult> {
  clearMarks(doc);
  const sentBefore = aiRequestsSent();
  const ctx: FillContext = { ...jobContext(url, doc, extras.job), answers: extras.answers };
  const base = isGreenhousePage(url, doc)
    ? autofillGreenhouse(profile, doc, ctx.jobCountry)
    : isLeverPage(url, doc)
    ? autofillLever(profile, doc, ctx.jobCountry)
    : isAshbyPage(url, doc)
    ? autofillAshby(profile, doc, ctx.jobCountry)
    : autofillGeneric(profile, doc, ctx.jobCountry);

  // Every question the ATS pass left empty, whatever its control: profile answers, then the answer bank.
  const { filled, unmapped } = await fillQuestions(doc, profile, ctx);
  const ai = await fillByAIMapping(unmapped, profile, ctx, extras.mapLabels ?? mapWithBackend, extras.labelKeys, detectPlatform(url, doc));
  const aiMapped = ai.filled;
  const attached = await attachResume(doc, extras.resume);
  const drafted = extras.draft ? await fillByDraft(doc, url, extras.draft) : {};
  const draftCount = Object.keys(drafted).length;
  const fromBank = filled.filter((f) => f.source === 'bank').length;
  const aiCount = Object.keys(aiMapped).length;
  const fieldsFilled = base.fieldsFilled + filled.length + aiCount + draftCount + (attached ? 1 : 0);
  const details: Record<string, string> = { ...(base.details || {}) };
  for (const f of filled) details[f.field] = f.source === 'bank' ? 'Saved answer' : f.value;
  for (const [label, v] of Object.entries(aiMapped)) details[label] = `${v} (AI-mapped, check)`;
  for (const [label, v] of Object.entries(drafted)) details[label] = `${v}… (AI draft, review)`;
  if (attached) details['Resume'] = extras.resume?.name || 'attached';

  const report = buildFillReport(doc);
  const platform = detectPlatform(url, doc);
  // Applications that run over several pages: the controls of the next step do not exist yet.
  const steps = MULTI_STEP.has(platform) ? ' This site applies in steps: run autofill again on each step.' : '';
  let fieldReports: AutofillResult['fieldReports'];
  try {
    fieldReports = buildFieldReports(doc, url, platform, profile, ctx, { resumeProvided: !!extras.resume });
    // Fields the AI resolved: which key it chose, so the API can see which patterns the rules should learn. Metadata only.
    const host = new URL(url).hostname.toLowerCase();
    for (const { q, key } of ai.resolved) {
      const r = describe(q.el, q.label, q.required, q.options, key, 'ai_mapped', platform, host, cleanPath(url));
      if (r) fieldReports.push(r);
    }
    fieldReports = fieldReports.slice(0, 50);
  } catch { fieldReports = []; }
  return {
    ...base,
    success: fieldsFilled > 0,
    fieldsFilled,
    details,
    report,
    fieldReports,
    aiRequests: aiRequestsSent() - sentBefore,
    ...(Object.keys(ai.learned).length ? { learnedLabelKeys: ai.learned } : {}),
    message:
      fieldsFilled > 0
        ? `Filled ${fieldsFilled} ${fieldsFilled === 1 ? 'field' : 'fields'}${fromBank ? `, ${fromBank} from saved answers` : ''}${aiCount ? `, ${aiCount} mapped by AI (check them)` : ''}${draftCount ? `, ${draftCount} drafted by AI (read them)` : ''}${attached ? ', resume attached' : ''}.${report.empty.length ? ` ${report.empty.length} required ${report.empty.length === 1 ? 'field is' : 'fields are'} still empty.` : ''}${steps}`
        : base.message,
  };
}
