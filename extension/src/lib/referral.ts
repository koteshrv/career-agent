/**
 * Referral asks on LinkedIn: the note is drafted from the profile and the job, filled into LinkedIn's own box (never sent),
 * and the ask is written on the pipeline entry (contact, note, follow-up date) so it is not forgotten.
 */
import type { TrackedApplication } from '../types';

export const TONES = ['professional', 'warm', 'concise', 'confident'] as const;
export type Tone = (typeof TONES)[number];
export type NoteKind = 'linkedin_note' | 'referral';
/** What the drafts are kept as between the job page and the person's LinkedIn page. */
export interface ReferralDraft { title: string; company: string; url: string; linkedin_note?: string; referral?: string }
export const DRAFT_KEY = 'careeragent_referral_draft';
/** LinkedIn's limit for a note sent with a connection request. */
export const CONNECT_LIMIT = 200;
const DAY = 86_400_000;

export const NO_PROFILE = 'Your profile is empty, so the note would have nothing real to say. Add your resume or experience in Settings → Profile, then write it.';
/** Whether the profile holds anything to write from (the hosted API wants the same). */
export const profileReady = (p: { headline?: string; summary?: string; skills?: unknown[]; experiences?: unknown[]; resumeText?: string }): boolean =>
  !!(p.summary?.trim() || p.resumeText?.trim() || p.experiences?.length || (p.headline?.trim() && p.skills?.length));

/** At most `max` characters, cut at a sentence end, else a word end. */
export function fitNote(text: string, max = CONNECT_LIMIT): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (sentence > max * 0.5) return cut.slice(0, sentence + 1);
  return cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : max).replace(/[,;:\s]+$/, '');
}

/** "Hi," becomes "Hi Priya," once the person's name is known. */
export const greet = (text: string, first: string): string => (first ? text.replace(/^(hi|hello|hey)\s*,/i, (_m, g: string) => `${g} ${first},`) : text);

/** The person's name from LinkedIn's dialog title ("Invite Priya Shah to connect") or a profile heading. */
export function personName(text: string): string {
  const m = text.match(/Invite\s+(.+?)\s+to connect/i);
  return (m ? m[1] : text).replace(/\s+/g, ' ').replace(/\(.*?\)/g, '').trim().slice(0, 80);
}

export const isLinkedInPeople = (url: string): boolean => {
  try { const u = new URL(url); return /(^|\.)linkedin\.com$/.test(u.hostname) && /^\/(in|messaging|search\/results\/people)\b/.test(u.pathname); } catch { return false; }
};

export const peopleSearchUrl = (company: string) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(company)}`;

/** The pipeline entry for this job with the ask written on it: who, when, and a follow-up in 5 days. null when the job is not tracked. */
export function withAsk(apps: TrackedApplication[], d: Pick<ReferralDraft, 'title' | 'company' | 'url'>, name: string, now = new Date()): TrackedApplication[] | null {
  const i = apps.findIndex((a) => (d.url && a.url === d.url) || (a.company.toLowerCase() === d.company.toLowerCase() && a.title.toLowerCase() === d.title.toLowerCase()));
  if (i < 0) return null;
  const a = apps[i];
  const line = `Asked ${name || 'someone'} for a referral on ${now.toISOString().slice(0, 10)}.`;
  const next = { ...a, contactName: a.contactName || name || undefined, notes: a.notes ? `${a.notes}\n${line}` : line, followUpDate: new Date(now.getTime() + 5 * DAY).toISOString(), followedUp: false, updatedAt: now.toISOString() };
  return apps.map((x, j) => (j === i ? next : x));
}
