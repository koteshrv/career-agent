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
import { applyAnswer, type Question } from './fields';
import { isAIMappableKey } from './canonical';
import { countryOf } from './geo';
import { normalizeQuestion } from '../answers';
import { mapLabelsWithAI } from '../ai-client';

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
export async function mapWithBackend(fields: AIMapField[]): Promise<Array<string | null | undefined>> {
  const res = await mapLabelsWithAI(fields.map((f) => ({ label: f.label, type: f.kind, ...(f.options?.length ? { options: f.options } : {}) })));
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
  /** The AI label mapper; tests pass their own. */
  mapLabels?: (fields: AIMapField[]) => Promise<Array<string | null | undefined>>;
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
  return { jobCountry: countryOf(j?.location), company: j?.company || '' };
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
): Promise<{ filled: Record<string, string>; learned: Record<string, string> }> {
  const out: Record<string, string> = {};
  const learned: Record<string, string> = {};
  if (!unmapped.length) return { filled: out, learned };
  let cache = known;
  const norm = unmapped.map((q) => normalizeQuestion(q.label));
  const ask = unmapped.filter((_q, i) => !(norm[i] in cache));
  if (ask.length) {
    let keys: Array<string | null | undefined> = [];
    try {
      keys = await mapLabels(ask.map((q) => ({ label: q.label, kind: q.kind, ...(q.options.length ? { options: q.options } : {}) })));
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
  }
  return { filled: out, learned };
}

/** Executes ATS autofill for the current page. */
export async function executeAutofill(
  profile: CandidateProfile,
  url: string = window.location.href,
  doc: Document = document,
  extras: AutofillExtras = {}
): Promise<AutofillResult> {
  clearMarks(doc);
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
  const ai = await fillByAIMapping(unmapped, profile, ctx, extras.mapLabels ?? mapWithBackend, extras.labelKeys);
  const aiMapped = ai.filled;
  const attached = await attachResume(doc, extras.resume);
  const fromBank = filled.filter((f) => f.source === 'bank').length;
  const aiCount = Object.keys(aiMapped).length;
  const fieldsFilled = base.fieldsFilled + filled.length + aiCount + (attached ? 1 : 0);
  const details: Record<string, string> = { ...(base.details || {}) };
  for (const f of filled) details[f.field] = f.source === 'bank' ? 'Saved answer' : f.value;
  for (const [label, v] of Object.entries(aiMapped)) details[label] = `${v} (AI-mapped, check)`;
  if (attached) details['Resume'] = extras.resume?.name || 'attached';

  const report = buildFillReport(doc);
  return {
    ...base,
    success: fieldsFilled > 0,
    fieldsFilled,
    details,
    report,
    ...(Object.keys(ai.learned).length ? { learnedLabelKeys: ai.learned } : {}),
    message:
      fieldsFilled > 0
        ? `Filled ${fieldsFilled} ${fieldsFilled === 1 ? 'field' : 'fields'}${fromBank ? `, ${fromBank} from saved answers` : ''}${aiCount ? `, ${aiCount} mapped by AI (check them)` : ''}${attached ? ', resume attached' : ''}.${report.empty.length ? ` ${report.empty.length} required ${report.empty.length === 1 ? 'field is' : 'fields are'} still empty.` : ''}`
        : base.message,
  };
}
