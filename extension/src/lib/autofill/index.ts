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
import { applyAnswer, collectQuestions, comboboxOptions, isEmptyQuestion, type Question, type Answer } from './fields';
import { isAIMappableKey, canonicalKey, isConsentOptions, isEeoKey } from './canonical';
import { countryOf } from './geo';
import { normalizeQuestion } from '../answers';
import { mapLabelsWithAI, answerForm, aiRequestsSent, type FormQuestion, type FormAnswer } from '../ai-client';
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
  /** Answers the whole form's open questions in one request (/v1/ai/answer-form); left out when AI is not available. */
  form?: (questions: FormQuestion[], job: { title: string; company: string; excerpt: string }) => Promise<FormAnswer[]>;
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

/** Most questions one autofill sends: the whole form goes in one request (the API takes 80). */
const MAX_QUESTIONS = 60;
const CHOICE_KINDS = new Set(['select', 'radio', 'buttons', 'combobox', 'dropdown']);

/** The backend's form answerer, for the content script. */
export const answerFormWithBackend: NonNullable<AutofillExtras['form']> = (questions, job) => answerForm(questions, job);

/**
 * Everything the rules and the mapper left empty (dropdowns, radios, Yes/No rows and free-text questions) goes to
 * /v1/ai/answer-form as ONE request: the account pays per request. Answers come from the profile and resume only;
 * consent, EEO, personal data and company trivia are never sent. A "?" answer leaves the question empty.
 */
/** Why the last fillByForm left its questions empty (shown after the result), '' when it did not. */
let formNote = '';

async function fillByForm(doc: Document, url: string, form: NonNullable<AutofillExtras['form']>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  formNote = '';
  const qs = collectQuestions(doc).filter((q) => {
    const choice = CHOICE_KINDS.has(q.kind);
    // A required short-text box worded as a question ("Do you have 4+ years of …") is as much a question as a textarea.
    const asked = (q.kind === 'text' || q.kind === 'number') && q.required && q.label.length > 25 && /\?|\b(do you|have you|are you|years of|describe|why)\b/i.test(q.label);
    if ((!choice && q.kind !== 'textarea' && !asked) || !q.label || !isEmptyQuestion(q)) return false;
    // Every empty choice goes to the AI, consent and EEO included: the user reviews the form before submitting.
    if (choice) return true;
    return !/cover letter|additional (information|comments)|anything else/i.test(q.label);
  }).slice(0, MAX_QUESTIONS);
  if (!qs.length) return out;
  // Comboboxes list their options only when opened: read them so the AI picks from the real choices.
  for (const q of qs) {
    if (q.kind !== 'combobox' || q.options.length) continue;
    const opts = await comboboxOptions(q.el as HTMLInputElement).catch(() => []);
    if (opts.length && opts.length <= 40) q.options = opts;
  }
  let d: Partial<JobDetails> | null = null;
  try { d = extractJobDetails(url, doc); } catch {}
  const job = { title: d?.title || 'Position', company: d?.company || doc.title || 'Company', excerpt: (d?.description || '').slice(0, 1500) };
  let answers: { n: number; a: string }[];
  try {
    answers = await form(qs.map((q, i) => ({
      n: i + 1,
      q: q.label.replace(/\s*\*\s*$/, '').slice(0, 300),
      ...(q.options.length ? { options: q.options.slice(0, 40).map((o) => o.slice(0, 120)) } : {}),
    })), job);
  } catch (e) { // out of allowance, signed out or offline: the questions stay empty, and the user is told why
    formNote = `AI answers skipped: ${e instanceof Error ? e.message : 'the request failed'}`;
    return out;
  }
  for (const { n, a } of answers) {
    const q = qs[n - 1];
    const r = a.replace(/[*"]/g, '').trim();
    if (!q || !r || r === '?') continue;
    if (q.kind === 'textarea') {
      setNativeValue(q.el as HTMLTextAreaElement, a.trim());
      markAIMapped(q.el);
      q.el.setAttribute('title', 'Drafted by AI from your profile and resume. Read it and edit before you submit.');
      out[q.label.slice(0, 60)] = a.trim().slice(0, 60);
      continue;
    }
    const ans: Answer = /^yes\b/i.test(r) ? { text: 'Yes', yes: true } : /^no\b/i.test(r) ? { text: 'No', yes: false } : { text: r };
    const set = applyAnswer(q, ans);
    const value = set instanceof Promise ? await set : set;
    if (!value) continue;
    const hit = q.controls.filter((c) => c.hasAttribute('data-careeragent-filled'));
    (hit.length ? hit : [q.el]).forEach(markAIMapped);
    out[q.label.slice(0, 60)] = value;
  }
  if (!Object.keys(out).length) formNote = 'AI had no answer for the open questions from your profile and resume. Add details in your profile and try again.';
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
  formNote = '';
  const drafted = extras.form ? await fillByForm(doc, url, extras.form) : {};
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
        ? `Filled ${fieldsFilled} ${fieldsFilled === 1 ? 'field' : 'fields'}${fromBank ? `, ${fromBank} from saved answers` : ''}${aiCount ? `, ${aiCount} mapped by AI (check them)` : ''}${draftCount ? `, ${draftCount} drafted by AI (read them)` : ''}${attached ? ', resume attached' : ''}.${formNote ? ` ${formNote}` : ''}${leftNote(report.empty)}${steps}`
        : base.message,
  };
}

/** What is left after a run, in words: questions that are the user's call by design, then anything a rule could not fill. */
function leftNote(empty: string[]): string {
  const mine = (l: string) => { const k = canonicalKey(l); return k === 'consent' || k === 'user' || isEeoKey(k); };
  const forYou = empty.filter(mine);
  const rest = empty.length - forYou.length;
  const short = (l: string) => l.replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return `${forYou.length ? ` Left for you: ${forYou.slice(0, 4).map(short).join(', ')}${forYou.length > 4 ? ` and ${forYou.length - 4} more` : ''} (we don't guess these).` : ''}${rest ? ` ${rest} required ${rest === 1 ? 'field is' : 'fields are'} still empty.` : ''}`;
}
