import type { CandidateProfile, SavedAnswer } from '../../types';
import { setNativeSelect, checkMatchingRadio } from './helpers';
import { canonicalKey, isConsentOptions, isEeoKey, PROFILE_KEYS } from './canonical';
import { countryOf, cityAliases, COUNTRY_NAMES, parseLocation } from './geo';
import { collectQuestions, isEmptyQuestion, applyAnswer, type Answer, type Question, type Kind } from './fields';
import { markFilled } from './report';
import { findByKey, findByLabel } from '../answers';

/**
 * Answers that come from the profile and are shared by every ATS (contact, location, work authorization, CTC, notice
 * period, experience, current employer), plus the answer bank, applied to every control type.
 */

const AUTHORIZED = new Set(['US_CITIZEN', 'GREEN_CARD', 'PERMANENT_RESIDENT']);
/** "Authorized to work … without sponsorship?" asks both questions at once. */
const WITHOUT_SPONSORSHIP = /without (the need for |needing |requiring )?(any |a )?(visa |employer |company )?sponsor/i;

export type WorkAuthAnswer = { field: 'Work Authorized' | 'Requires Sponsorship'; yes: boolean };

/**
 * Yes/No for a work-authorization or sponsorship question, or null to leave it to the user. With a per-country profile
 * the answer is for the country the question names, else the job's country; with neither known, nothing is answered.
 * Needing sponsorship never answers "authorized to work: No"; "authorized without sponsorship?" asks both at once.
 */
export function workAuthAnswer(label: string, p: CandidateProfile, jobCountry?: string | null): WorkAuthAnswer | null {
  const key = canonicalKey(label);
  if (key !== 'workAuthorization' && key !== 'requiresSponsorship') return null;
  let authorized: boolean;
  let sponsorship: boolean;
  const byCountry = p.workAuthByCountry && Object.keys(p.workAuthByCountry).length ? p.workAuthByCountry : null;
  if (byCountry) {
    const country = countryOf(label) ?? jobCountry ?? null;
    const status = country ? byCountry[country] : undefined;
    if (!status) return null;
    sponsorship = status === 'needs_sponsorship';
    authorized = !sponsorship;
  } else if (p.workAuthorization === 'INDIAN_CITIZEN' || p.workAuthorization === 'NEED_VISA_ABROAD') {
    // Authorized in India only. Abroad: sponsorship is needed when the profile says so ("I will need visa sponsorship"),
    // otherwise the user knows better (a work visa already held) and the question stays theirs.
    const country = countryOf(label) ?? jobCountry ?? null;
    if (!country) return null;
    if (country !== 'IN' && !p.requiresSponsorship && p.workAuthorization === 'INDIAN_CITIZEN') return null;
    sponsorship = country !== 'IN';
    authorized = country === 'IN';
    if (key === 'workAuthorization' && !authorized && !WITHOUT_SPONSORSHIP.test(label)) return { field: 'Work Authorized', yes: false };
  } else {
    if (!p.workAuthorization) return null;
    sponsorship = p.requiresSponsorship || p.workAuthorization === 'NEED_SPONSORSHIP';
    authorized = AUTHORIZED.has(p.workAuthorization);
  }
  if (WITHOUT_SPONSORSHIP.test(label)) return sponsorship ? { field: 'Work Authorized', yes: false } : authorized ? { field: 'Work Authorized', yes: true } : null;
  if (key === 'workAuthorization') return authorized ? { field: 'Work Authorized', yes: true } : null;
  return { field: 'Requires Sponsorship', yes: sponsorship };
}

/** Picks Yes or No in a native select, radio group or Yes/No button row inside `field`. */
export function chooseYesNo(field: Element, yes: boolean): boolean {
  const re = yes ? /^\s*yes\b/i : /^\s*no\b/i;
  const select = field.querySelector<HTMLSelectElement>('select');
  if (select && setNativeSelect(select, (t, v) => re.test(t) || re.test(v))) return true;
  if (checkMatchingRadio(field, re)) return true;
  const button = Array.from(field.querySelectorAll<HTMLButtonElement>('button')).find((b) => re.test(b.textContent || '') && /^\s*(yes|no)\s*$/i.test(b.textContent || ''));
  if (!button) return false;
  button.click();
  markFilled(button);
  return true;
}

/** Work-auth / sponsorship for one ATS question block; returns the detail to report, if any. */
export function fillWorkAuth(field: Element, label: string, p: CandidateProfile, jobCountry?: string | null): WorkAuthAnswer | null {
  const a = workAuthAnswer(label, p, jobCountry);
  return a && chooseYesNo(field, a.yes) ? a : null;
}

const num = (s: string | undefined) => {
  const n = Number(String(s ?? '').replace(/,/g, '').trim());
  return String(s ?? '').trim() && Number.isFinite(n) ? n : null;
};
const fmt = (n: number) => String(Math.round(n * 100) / 100);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface FillContext {
  /** ISO code of the job's country (from the posting or the job record). */
  jobCountry?: string | null;
  /** The hiring company's name, for "Have you worked for <Company>?". */
  company?: string;
  answers?: Record<string, SavedAnswer>;
}

/** "B.Tech" → the spellings option lists use for the same level ("Bachelor's Degree", "B.E./B.Tech", "Graduate"). */
function degreeAlts(degree: string | undefined): string[] {
  const d = (degree ?? '').toLowerCase();
  if (/^(b\.?\s?(tech|e|sc|com|a|ca|ba|arch|des)\b|bachelor|undergrad|be\b)/.test(d)) return ["bachelor's degree", 'bachelors degree', 'bachelor', 'graduate', 'bachelor of technology', 'bachelor of engineering', 'b.e./b.tech', 'undergraduate'];
  if (/^(m\.?\s?(tech|e|sc|com|a|ca|ba|s|des)\b|mba|pgdm|master|post ?grad)/.test(d)) return ["master's degree", 'masters degree', 'master', 'post graduate', 'postgraduate', 'master of technology', 'm.e./m.tech'];
  if (/^(ph\.?d|doctor)/.test(d)) return ['doctorate', 'phd', 'ph.d'];
  if (/diploma/.test(d)) return ['diploma'];
  return [];
}

/** The current role from the profile's experiences. */
const currentJob = (p: CandidateProfile) =>
  p.experiences?.find((e) => e.current) ?? p.experiences?.find((e) => !e.endDate?.trim() || /present|current|now|ongoing/i.test(e.endDate)) ?? null;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** Year and month (1-12, when known) of a resume date: "2022", "2022-03", "03/2022", "Mar 2022". */
export function parseYearMonth(s: string | undefined): { year: number; month?: number } | null {
  const t = (s ?? '').trim();
  const y = t.match(/\b(19|20)\d{2}\b/);
  if (!y) return null;
  const name = MONTHS.findIndex((m) => new RegExp(`\\b${m.slice(0, 3)}`, 'i').test(t));
  const num = t.match(/\b(19|20)\d{2}[-/.](\d{1,2})\b/)?.[2] ?? t.match(/\b(\d{1,2})[-/.](19|20)\d{2}\b/)?.[1];
  const month = name >= 0 ? name + 1 : num && +num >= 1 && +num <= 12 ? +num : undefined;
  return { year: +y[0], month };
}

/**
 * The profile's answer for a canonical key, shaped to what the label asks for (lakhs, rupees, days or months), or null
 * when the profile has no value.
 */
export function profileAnswer(key: string, label: string, p: CandidateProfile, ctx: FillContext = {}, kind: Kind = 'text'): (Answer & { field: string }) | null {
  const l = label.toLowerCase();
  const text = (field: string, v: string | undefined | null, extra: Partial<Answer> = {}) => (v && v.trim() ? { field, text: v.trim(), ...extra } : null);
  const loc = parseLocation(p.location || '');
  const typeahead = kind === 'combobox';
  const money = (lpa: number | null, field: string) => {
    if (lpa === null) return null;
    if (/lpa|lakh|lac\b|lacs|\bl\)/.test(l)) return { field, text: fmt(lpa), num: lpa };
    if (/\binr\b|₹|rupees|in rs\b|per annum|annual|p\.a\./.test(l)) return { field, text: String(Math.round(lpa * 100_000)), num: lpa };
    return { field, text: kind === 'number' ? fmt(lpa) : `${fmt(lpa)} LPA`, num: lpa };
  };
  const edu = p.education?.[0];
  switch (key) {
    case 'firstName': return text(/preferred|nick|known as|go by/.test(l) ? 'Preferred name' : 'First name', p.firstName);
    case 'lastName': return text('Last name', p.lastName);
    case 'fullName': return text('Full name', `${p.firstName ?? ''} ${p.lastName ?? ''}`);
    case 'email': return text('Email', p.email);
    case 'phone': return text('Phone', p.phone);
    case 'linkedinUrl': return text('LinkedIn', p.linkedinUrl);
    case 'githubUrl': return text('GitHub', p.githubUrl);
    case 'portfolioUrl':
    case 'website': return text('Portfolio', p.portfolioUrl);
    case 'headline': return text('Headline', p.headline);
    case 'summary': return text('Summary', p.summary);
    case 'skills': return text('Skills', p.skills?.join(', '));
    case 'degree': return text('Degree', edu?.degree, { alts: degreeAlts(edu?.degree) });
    case 'phoneType': return { field: 'Phone type', text: 'Mobile', alts: ['Cell', 'Cellular', 'Personal'] };
    // The first city the profile prefers, else where the candidate lives.
    case 'preferredLocation': {
      const city = p.preferredLocations?.[0]?.split(',')[0].trim() || loc.city;
      return text('Preferred location', city, { alts: cityAliases(city), prefix: typeahead });
    }
    case 'institution': return text('Institution', edu?.institution);
    case 'fieldOfStudy': return text('Field of study', edu?.fieldOfStudy);
    case 'gradYear': return text('Graduation year', edu?.graduationYear);
    // Location in the shape the label asks for; a typeahead gets the city typed and the first option starting with it.
    case 'city':
    case 'location':
      if (typeahead || key === 'city') return text('City', loc.city, { alts: cityAliases(loc.city), prefix: typeahead });
      if (/city and state|city, state|city\/state/.test(l)) return text('City and state', loc.state ? `${loc.city}, ${loc.state}` : null);
      if (/^\s*(state|province)\b|state\/province|state of residence/.test(l)) return text('State', loc.state);
      return text('Location', p.location);
    case 'country':
      // "Countries you anticipate working in" is about the job, not where the candidate lives.
      if (/anticipate|plan to work|intend to work|expect to work/.test(l)) return ctx.jobCountry ? text('Country', COUNTRY_NAMES[ctx.jobCountry]?.[0], { alts: COUNTRY_NAMES[ctx.jobCountry] }) : null;
      return text('Country', loc.country, { alts: loc.code ? COUNTRY_NAMES[loc.code] : [] });
    case 'currentCompany': return text('Current company', p.currentCompany || currentJob(p)?.company);
    case 'currentTitle': return text('Current title', currentJob(p)?.role, p.experiences?.length ? { alts: ['Experienced Professional'] } : {});
    // A lone "Current role" checkbox: ticked only while the job has no end date (its option text is the label itself).
    case 'jobCurrent': {
      if (kind !== 'checkbox') return text('Current title', currentJob(p)?.role);
      const job = currentJob(p);
      return job && (job.current || !job.endDate?.trim() || /present|current|now|ongoing/i.test(job.endDate)) ? { field: 'Current role', text: label.trim() } : null;
    }
    case 'jobStartMonth':
    case 'jobEndMonth':
    case 'jobStartYear':
    case 'jobEndYear': {
      const job = currentJob(p);
      // A job that has not ended has no end date to give.
      const d = parseYearMonth(key.startsWith('jobStart') ? job?.startDate : job?.current ? '' : job?.endDate);
      if (!d) return null;
      const label = key.startsWith('jobStart') ? 'Job start' : 'Job end';
      if (key.endsWith('Year')) return { field: `${label} year`, text: String(d.year), num: d.year };
      if (!d.month) return null;
      const name = MONTHS[d.month - 1];
      return { field: `${label} month`, text: name, num: d.month, alts: [name.slice(0, 3), String(d.month).padStart(2, '0'), String(d.month)] };
    }
    case 'expectedCtcLpa': return money(num(p.expectedCtcLpa), 'Expected CTC');
    case 'currentCtcLpa': return money(num(p.currentCtcLpa), 'Current CTC');
    case 'noticeDays': {
      const days = num(p.noticeDays);
      if (days === null) return null;
      if (/immediate/.test(l)) return { field: 'Available immediately', text: days === 0 ? 'Yes' : 'No', yes: days === 0 };
      if (/month/.test(l)) return { field: 'Notice period', text: fmt(days / 30), num: days / 30 };
      return { field: 'Notice period', text: kind === 'number' || /days/.test(l) ? fmt(days) : `${fmt(days)} days`, num: days };
    }
    case 'totalYoe': {
      const yoe = num(p.totalYoe);
      if (yoe === null) return null;
      return /month/.test(l) ? { field: 'Total experience', text: fmt(Math.round(yoe * 12)), num: Math.round(yoe * 12) } : { field: 'Total experience', text: fmt(yoe), num: yoe };
    }
    case 'workAuthorization':
    case 'requiresSponsorship': {
      const wa = workAuthAnswer(label, p, ctx.jobCountry);
      return wa ? { field: wa.field, text: wa.yes ? 'Yes' : 'No', yes: wa.yes } : null;
    }
    case 'saved:worked_here_before': {
      // "No" only when the label names this company (or "this company") and none of the candidate's jobs was there.
      const company = (ctx.company || '').trim();
      if (!company) return null;
      const first = company.split(/\s+/)[0].toLowerCase();
      const names = new RegExp(`\\b${esc(first)}`, 'i').test(label) || /this (company|organi[sz]ation|firm)|\bus\b|our (company|organi[sz]ation)/i.test(label);
      if (!names) return null;
      const past = [p.currentCompany, ...(p.experiences ?? []).map((e) => e.company)].filter((c): c is string => !!c?.trim());
      const worked = past.some((c) => c.toLowerCase().includes(first) || company.toLowerCase().includes(c.toLowerCase().split(/\s+/)[0]));
      return worked ? null : { field: 'Worked here before', text: 'No', yes: false };
    }
  }
  return null;
}

/** A saved answer as something every control type can take. */
export function bankAnswer(saved: SavedAnswer, key: string | null): Answer {
  const t = saved.answer.trim();
  const yn = t.match(/^(yes|no)\b/i);
  const n = t.match(/^\s*(\d+(?:\.\d+)?)\s*(years?|yrs?|days?|months?|lpa|l|lakhs?)?\s*$/i);
  return { text: t, yes: yn ? yn[1].toLowerCase() === 'yes' : undefined, num: n ? +n[1] : undefined, exact: isEeoKey(key) };
}

export interface Filled {
  question: Question;
  key: string | null;
  field: string;
  value: string;
  source: 'profile' | 'bank';
}

/** The answer for one question: profile first, then the bank by key, then the bank by exact question. */
export function answerFor(q: Question, key: string | null, p: CandidateProfile, ctx: FillContext): { a: Answer; field: string; source: 'profile' | 'bank' } | null {
  if (key === 'consent' || isConsentOptions(q.options)) return null;
  if (key && PROFILE_KEYS.has(key)) {
    const a = profileAnswer(key, q.label, p, ctx, q.kind);
    if (a) return { a, field: a.field, source: 'profile' };
  }
  const answers = ctx.answers;
  if (!answers) return null;
  const byKey = findByKey(answers, key);
  if (byKey) return { a: bankAnswer(byKey, key), field: q.label.slice(0, 60), source: 'bank' };
  if (isEeoKey(key)) return null;
  const byLabel = findByLabel(answers, q.label);
  return byLabel ? { a: bankAnswer(byLabel, null), field: q.label.slice(0, 60), source: 'bank' } : null;
}

/**
 * Fills every empty question a rule or the bank can answer. Returns what it set, and the questions no rule knows
 * (candidates for the AI mapping: never EEO, consent or free text).
 */
export async function fillQuestions(doc: Document, p: CandidateProfile, ctx: FillContext = {}, kinds?: Kind[]): Promise<{ filled: Filled[]; unmapped: Question[] }> {
  const filled: Filled[] = [];
  const unmapped: Question[] = [];
  for (const q of collectQuestions(doc)) {
    if ((kinds && !kinds.includes(q.kind)) || !q.label || !isEmptyQuestion(q)) continue;
    const key = canonicalKey(q.label);
    const hit = answerFor(q, key, p, ctx);
    if (hit) {
      const set = applyAnswer(q, hit.a);
      const value = set instanceof Promise ? await set : set;
      if (value) {
        filled.push({ question: q, key, field: hit.field, value, source: hit.source });
        continue;
      }
    }
    if (!key && q.kind !== 'textarea' && !isConsentOptions(q.options)) unmapped.push(q);
  }
  return { filled, unmapped };
}

/** Text answers only, from the profile (CTC, notice period, experience, current company, …). Returns what it set. */
export function fillProfileFields(doc: Document, p: CandidateProfile, ctx: FillContext = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of collectQuestions(doc)) {
    if ((q.kind !== 'text' && q.kind !== 'number') || !q.label || !isEmptyQuestion(q)) continue;
    const hit = answerFor(q, canonicalKey(q.label), p, { ...ctx, answers: undefined });
    const value = hit && (applyAnswer(q, hit.a) as string | null);
    if (value) out[hit.field] = value;
  }
  return out;
}

/** Comboboxes only (react-select): work authorization, sponsorship, country, location. Returns what it picked. */
export async function fillComboboxes(doc: Document, p: CandidateProfile, ctx: FillContext = {}): Promise<Record<string, string>> {
  const { filled } = await fillQuestions(doc, p, { ...ctx, answers: undefined }, ['combobox']);
  return Object.fromEntries(filled.map((f) => [f.field, f.value]));
}

/** The value for an India-style profile question (CTC, notice, total experience, current company), or null. */
export function profileFieldValue(label: string, p: CandidateProfile, numeric = false): { field: string; value: string } | null {
  const key = canonicalKey(label);
  if (!key || !['expectedCtcLpa', 'currentCtcLpa', 'noticeDays', 'totalYoe', 'currentCompany'].includes(key)) return null;
  const a = profileAnswer(key, label, p, {}, numeric ? 'number' : 'text');
  return a ? { field: a.field, value: a.text } : null;
}

export { comboboxValue } from './fields';
