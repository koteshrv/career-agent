import type { JobDetails } from '../types';
import { request } from './messages';

/**
 * The content script's door to AI. Autofill calls these two functions and nothing else; how they reach a model
 * (backend, the user's own key, provider routing) lives behind them.
 *
 * STUB: the AI-routing rework implements mapLabelsWithAI. Until then it maps nothing, so autofill stays rules + bank.
 */

/** One form question the rules could not place. Never EEO, consent or free text. */
export interface AIMapField {
  label: string;
  /** text | number | select | radio | checkbox | combobox | buttons */
  kind: string;
  /** The choices a select, radio, checkbox, combobox or button row offers. */
  options?: string[];
}

/**
 * Names, for each field (same order), the key that answers it, exactly as the hosted /v1/ai/autofill-map returns it:
 * a canonical key ("currentCompany", "expectedCtcLpa", "city", … — API_KEYS in autofill/canonical.ts), `saved:<slug>`
 * for a saved answer, or `unknown` / `eeo` / null for "leave it" (cached, so that label is not asked again). Returning
 * fewer entries than fields (e.g. [] when no AI is reachable or the call failed) means "not answered": nothing is
 * cached and the next form asks again. Autofill fills from the profile or the answer bank by the returned key; the AI
 * never supplies values. Called once per form, with only the fields no rule or cache knows.
 */
export async function mapLabelsWithAI(_fields: AIMapField[]): Promise<Array<string | null>> {
  return [];
}

/** Drafts an answer to a free-text question for the user to edit. Only ever called from a button the user clicks. */
export async function draftAnswer(question: string, job: JobDetails | null): Promise<string> {
  const { answer } = await request<{ answer: string }>(
    {
      type: 'GENERATE_AI_ANSWER',
      question,
      job: job || { title: 'Position', company: document.title || 'Company', location: '', url: location.href, atsType: 'generic' },
    },
    90_000,
  );
  return answer;
}
