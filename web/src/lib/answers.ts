import type { CandidateProfile } from '../types/profile';

const AUTH_LABEL: Record<Exclude<CandidateProfile['workAuthorization'], ''>, string> = {
  INDIAN_CITIZEN: 'Indian citizen',
  NEED_VISA_ABROAD: 'Indian citizen, need a visa for roles abroad',
  US_CITIZEN: 'US citizen',
  PERMANENT_RESIDENT: 'Permanent resident',
  STUDENT_VISA: 'Student visa (F-1 / OPT)',
  NEED_SPONSORSHIP: 'Need visa sponsorship',
  OTHER: 'Other',
};

export type Answer = { label: string; shown: string; copy: string; long?: boolean };

const set = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/** The answers application forms ask for, from this browser's profile. Only what is filled in. */
export function answersFor(p: CandidateProfile, coverLetter?: string): { answers: Answer[]; missing: string[] } {
  const answers: Answer[] = [];
  const missing: string[] = [];
  const add = (label: string, shown: string | null, copy = shown) => (shown && copy ? answers.push({ label, shown, copy }) : missing.push(label));

  add('Full name', `${p.firstName} ${p.lastName}`.trim() || null);
  add('Email', p.email.trim() || null);
  add('Phone', p.phone.trim() || null);
  add('LinkedIn', p.linkedinUrl.trim() || null);
  if (set(p.currentCtcFixedLpa)) {
    const total = +(p.currentCtcFixedLpa + (p.currentCtcVariableLpa ?? 0)).toFixed(2);
    // Forms ask for one number in LPA: the copy is the total, the breakdown is shown for reference.
    add('Current CTC (LPA)', set(p.currentCtcVariableLpa) && p.currentCtcVariableLpa > 0 ? `${total} LPA (${p.currentCtcFixedLpa} fixed + ${p.currentCtcVariableLpa} variable)` : `${total} LPA`, String(total));
  } else add('Current CTC (LPA)', null);
  add('Expected CTC (LPA)', set(p.expectedCtcLpa) ? `${p.expectedCtcLpa} LPA` : null, set(p.expectedCtcLpa) ? String(p.expectedCtcLpa) : null);
  const lwd = p.servingNotice && p.lastWorkingDay ? new Date(`${p.lastWorkingDay}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const days = set(p.noticePeriodDays) ? (p.noticePeriodDays === 0 ? 'Immediate joiner' : `${p.noticePeriodDays} days`) : '';
  add('Notice period', lwd ? `Serving notice${days && p.noticePeriodDays ? ` (${days})` : ''}, last working day ${lwd}` : days || null);
  add('Work authorization', p.workAuthorization ? AUTH_LABEL[p.workAuthorization] : null);
  if (coverLetter?.trim()) answers.push({ label: 'Cover letter', shown: coverLetter.replace(/\s+/g, ' ').trim(), copy: coverLetter.trim(), long: true });
  return { answers, missing };
}
