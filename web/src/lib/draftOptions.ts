import { parseQuery } from './nlquery';
import type { DraftEmphasis, DraftMode, DraftOptions, DraftTone } from './saas/client';

/** The Drafts page's controls (tone, emphasis, skills, notes). Pure helpers; the caps match the API (src/saas/draftOptions.ts). */
export const TONES: { value: DraftTone; label: string }[] = [
  { value: 'professional', label: 'Professional' }, { value: 'warm', label: 'Warm' }, { value: 'concise', label: 'Concise' }, { value: 'confident', label: 'Confident' },
];
export const EMPHASES: { value: DraftEmphasis; label: string }[] = [
  { value: 'impact', label: 'Impact/metrics' }, { value: 'leadership', label: 'Leadership' }, { value: 'technical', label: 'Technical depth' }, { value: 'culture', label: 'Culture fit' },
];
export const LIMITS = { emphasis: 2, addSkills: 12, note: 200, extra: 500 } as const;
export const MODES: { value: DraftMode; label: string; hint: string }[] = [
  { value: 'polish', label: 'Polish', hint: 'Keep my resume as is: move the relevant parts up and reword a few lines.' },
  { value: 'full', label: 'Align fully', hint: 'Recast the whole resume around this job. Rewrites most bullets and the summary; you review every change.' },
];

const KEY = 'careeragent_draft_options';
export interface Remembered { tone?: DraftTone; emphasis: DraftEmphasis[] }

/** The last tone and emphasis, remembered in this browser (nothing else: skills and notes belong to one posting). */
export function readRemembered(): Remembered {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return {
      tone: TONES.some((t) => t.value === v?.tone) ? v.tone : undefined,
      emphasis: (Array.isArray(v?.emphasis) ? v.emphasis : []).filter((e: unknown) => EMPHASES.some((x) => x.value === e)).slice(0, LIMITS.emphasis),
    };
  } catch {
    return { emphasis: [] };
  }
}
export function writeRemembered(r: Remembered): void {
  try { localStorage.setItem(KEY, JSON.stringify(r)); } catch { /* private mode: not remembered */ }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text: string, skill: string) => new RegExp(`(^|[^a-z0-9+#])${escape(skill.toLowerCase())}($|[^a-z0-9+#])`).test(text);

/**
 * Skills against a posting. `inProfile`: the profile's skills the posting mentions (a skill the profile names, in the profile's
 * spelling); `others`: the remaining profile skills; `missing`: skills the posting asks for (the search vocabulary's canonical
 * names) that the profile does not list.
 */
export function skillMatch(profileSkills: string[], description: string): { inProfile: string[]; others: string[]; missing: string[] } {
  const text = description.toLowerCase();
  const have = [...new Set(profileSkills.map((s) => s.trim()).filter(Boolean))];
  const inProfile = have.filter((s) => mentions(text, s));
  const others = have.filter((s) => !inProfile.includes(s));
  const asked = description.trim() ? parseQuery(description.slice(0, 6000), new Set(['skills'])).filters.skills ?? [] : [];
  const haveLower = new Set(have.map((s) => s.toLowerCase()));
  const missing = asked.filter((s) => !haveLower.has(s.toLowerCase()) && !have.some((h) => mentions(h.toLowerCase(), s))).slice(0, 8);
  return { inProfile, others, missing };
}

/** The request fields for the chosen controls; empty parts are left out. */
export function optionsBody(o: { tone?: DraftTone; emphasis: DraftEmphasis[]; addSkills: string[]; mode: DraftMode; note: string; extra: string }): DraftOptions {
  const note = o.note.trim().slice(0, LIMITS.note), extra = o.extra.trim().slice(0, LIMITS.extra);
  return {
    ...(o.tone ? { tone: o.tone } : {}),
    ...(o.emphasis.length ? { emphasis: o.emphasis.slice(0, LIMITS.emphasis) } : {}),
    ...(o.addSkills.length ? { add_skills: o.addSkills.slice(0, LIMITS.addSkills) } : {}),
    ...(o.mode === 'full' ? { mode: 'full' as const } : {}),
    ...(note ? { note } : {}),
    ...(extra ? { extra } : {}),
  };
}
