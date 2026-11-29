import { cityIn } from './geo';

/**
 * Canonical answer keys. A form label maps to the one thing it asks for: a profile field ("expected_ctc_lpa"), or a
 * saved answer the user gives once and reuses everywhere ("saved:source_how_heard", "saved:skill_years_kafka"). Answers are looked
 * up by key, never by how similar two labels look, so "Expected CTC" can never reuse "Current CTC".
 *
 * Special keys: "consent" (never filled, never sent to AI), "user" (left for the user; only an answer saved for the
 * exact same label is reused), "eeo:*" (only the user's own saved choice for that exact key, never AI, never fuzzy).
 */

/**
 * The hosted API's canonical keys (/v1/ai/autofill-map returns these, or `saved:<slug>`, `unknown`, `eeo`). Rules use
 * the same vocabulary, so a rule-mapped and an AI-mapped field fill from the same place.
 */
export const API_KEYS = new Set([
  'firstName', 'lastName', 'fullName', 'email', 'phone', 'location', 'city', 'country', 'address', 'postalCode',
  'linkedinUrl', 'githubUrl', 'portfolioUrl', 'website', 'headline', 'summary', 'currentCompany', 'currentTitle',
  'totalYoe', 'relevantYoe', 'skills', 'workAuthorization', 'requiresSponsorship', 'willingToRelocate', 'noticeDays',
  'servingNotice', 'lastWorkingDay', 'availableFrom', 'currentCtcLpa', 'expectedCtcLpa', 'expectedSalary', 'degree',
  'institution', 'fieldOfStudy', 'gradYear', 'resume', 'coverLetter',
]);
/** Keys the profile answers (first; the bank is the fallback where a key is also bankable). */
export const PROFILE_KEYS = new Set([
  'firstName', 'lastName', 'fullName', 'email', 'phone', 'location', 'city', 'country', 'linkedinUrl', 'githubUrl',
  'portfolioUrl', 'website', 'headline', 'summary', 'currentCompany', 'currentTitle', 'totalYoe', 'skills',
  'workAuthorization', 'requiresSponsorship', 'noticeDays', 'currentCtcLpa', 'expectedCtcLpa', 'degree', 'institution',
  'fieldOfStudy', 'gradYear', 'jobStartMonth', 'jobStartYear', 'jobEndMonth', 'jobEndYear', 'jobCurrent', 'phoneType', 'preferredLocation', 'saved:worked_here_before',
]);
/** Canonical keys the profile has no field for: the user's own answer is saved and reused by key. */
const BANK_CANONICAL = new Set(['relevantYoe', 'willingToRelocate', 'servingNotice', 'address', 'postalCode', 'expectedSalary', 'degree', 'institution', 'fieldOfStudy', 'gradYear']);
/** About one employer, so never reused by key at another. */
const COMPANY_SPECIFIC = new Set(['saved:worked_here_before']);

export const isEeoKey = (k: string | null | undefined) => !!k && k.startsWith('eeo:');
/** A key the answer bank stores and reuses by key. */
export const isBankKey = (k: string | null | undefined) =>
  !!k && !COMPANY_SPECIFIC.has(k) && (isEeoKey(k) || k.startsWith('saved:') || BANK_CANONICAL.has(k));
/** A key an AI mapping may return that autofill acts on. `unknown`, `eeo` and anything else are ignored. */
export const isAIMappableKey = (k: string | null | undefined) => !!k && (API_KEYS.has(k) || /^saved:[a-z0-9_]+$/.test(k));

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]+/g, '_').replace(/^_+|_+$/g, '');

export const cleanLabel = (label: string) =>
  label.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').replace(/[\s*.:]+$/, '').replace(/\s*\((optional|required)\)\s*$/i, '').trim().toLowerCase();

const detail = (s: string) =>
  s.replace(/\(.*?\)/g, ' ').replace(/[?:.!]+/g, ' ').replace(/^\s*(the|a|an)\s+/, '').replace(/[^a-z0-9+#./ -]+/g, ' ').replace(/\s+/g, ' ').trim();
const GENERIC_EXPERIENCE = /^(professional|work|working|industry|overall|total|full[- ]time|relevant|it|corporate|post[- ]qualification|years?|yrs|months?)?$/;

const FREE_TEXT = /^(why|describe|tell us|explain|share (an|a|one|some)|walk us|give (us )?an example|what (motivates|excites|interests|draws)|please (describe|explain|elaborate|tell))\b/;

type Rule = [RegExp, string | ((m: RegExpMatchArray, l: string) => string | undefined)];

const RULES: Rule[] = [
  // Consent, privacy and legal acknowledgements: the user's call, always.
  [/\b(consent|privacy|acknowledg|i agree|agree to|terms and conditions|terms of (use|service)|opt[- ]?in|whatsapp|confidential information|gdpr|data protection|record(ing)? (my|the|of) interview|sanction|embargo|cuba|north korea|crimea|background (check|verification)|certify that|attest)/, 'consent'],
  [/if you selected a response to the prior question/, 'user'],
  // EEO and demographics.
  [/sexual orientation/, 'eeo:orientation'],
  [/transgender/, 'eeo:transgender'],
  [/\bgender\b|\bsex\b/, 'eeo:gender'],
  [/hispanic|latin[oax]\b/, 'eeo:hispanic'],
  [/\brace\b|ethnic/, 'eeo:race'],
  [/veteran/, 'eeo:veteran'],
  [/disabilit/, 'eeo:disability'],
  [/pronoun/, 'eeo:pronouns'],
  [/date of birth|\bdob\b|\bage\b|marital|religion|\bcaste\b|aadhaa?r|\bpan\b|passport/, 'user'],
  // About this employer and the people in it, not about the candidate in general.
  [/relative|family|anyone (at|in|from|who works|working)|associated with anyone|know anyone|referred by|referr(al|er) (name|code|email)|government (employee|official)|public official|conflict of interest/, 'user'],
  [/currently work for|(ever|previously|before) (worked|been employed|been an employee|interned)|have you worked (for|at|with) (?!a |an |any )|worked (for|at) .+ (before|previously|in the past)|been employed by|former employee|ex-?employee/, 'saved:worked_here_before'],
  // Work authorization: the need for a visa or sponsorship is checked before authorization, since "require a work
  // permit, visa or right to work support" mentions the right to work too.
  [/without (the need for |needing |requiring )?(any |a )?(visa |employer |company )?sponsor/, 'workAuthorization'],
  [/(requir|need)\w*\b.*\b(visa|permit|sponsor)|\bsponsor/, 'requiresSponsorship'],
  [/authori[sz]ed to work|legal(ly)? (right|authori[sz]|eligible|able|permitted|entitled)|right to work|eligib\w* to work|work authori[sz]ation|permitted to work|entitled to work/, 'workAuthorization'],
  // Where the candidate heard of the job.
  [/how did you (hear|learn|come to know|come across|find|get to know|discover)|where did you (hear|find|learn|see|come across)|how (did )?(you )?(got|get|came|come) to know|source of (this )?(application|hire|candidate)|referral source|^source$|^how did you hear/, 'saved:source_how_heard'],
  // Contact.
  [/preferred (first )?name|nick ?name|known as|name you go by/, 'firstName'],
  [/^(legal )?first name|given name|forename|^first$/, 'firstName'],
  [/^(legal )?(last|family) name|surname|^last$/, 'lastName'],
  [/^(your |full |legal |candidate'?s? |applicant'?s? )?(full )?name( \(.*\))?$|^name of (the )?(candidate|applicant)/, 'fullName'],
  [/phone (device )?type|type of phone|contact number type|^phone number type/, 'phoneType'],
  [/e-?mail/, 'email'],
  [/phone|mobile|contact (number|no)|telephone|\bcell\b/, 'phone'],
  [/^.{0,30}linked ?in.{0,30}$|linked ?in.*\b(url|profile|link|handle|id)\b/, 'linkedinUrl'],
  [/^.{0,30}git ?hub.{0,30}$|git ?hub.*\b(url|profile|link|handle|username)\b/, 'githubUrl'],
  [/portfolio|personal (website|site|url|page)|^website|^web ?site|^blog|^other (website|url|link)|^url$/, 'portfolioUrl'],
  [/^(resume|cv|résumé)/, 'resume'],
  [/graduation (year|date)|year of (graduation|passing|completion)|passing year|year passed|batch year/, 'gradYear'],
  // Compensation.
  [/(expect|desired|expectation|asking)\w*.*\b(ctc|salary|compensation|pay|package|remuneration|lpa|ote)\b|\b(ctc|salary|compensation|package|remuneration)\b.*\b(expect|desired)/, 'expectedCtcLpa'],
  [/(current|present|existing|last drawn|latest|annual)\w*.*\b(ctc|salary|compensation|package|remuneration|fixed pay|ote)\b|\bctc\b/, 'currentCtcLpa'],
  // Notice period and availability.
  // The dates of the job in an employment-history block ("Start date month", "End date year"): from the resume, not the
  // date the candidate could join.
  [/^(job |employment |role )?(start|from)( date)?\W*(month|mm)$|^(month|mm)\W*(of )?(job |employment )?(start|from)( date)?$/, 'jobStartMonth'],
  [/^(job |employment |role )?(start|from)( date)?\W*(year|yyyy)$|^(year|yyyy)\W*(of )?(job |employment )?(start|from)( date)?$/, 'jobStartYear'],
  [/^(job |employment |role )?(end|to)( date)?\W*(month|mm)$|^(month|mm)\W*(of )?(job |employment )?(end|to)( date)?$/, 'jobEndMonth'],
  [/^(job |employment |role )?(end|to)( date)?\W*(year|yyyy)$|^(year|yyyy)\W*(of )?(job |employment )?(end|to)( date)?$/, 'jobEndYear'],
  // A date the form wants ("Earliest start date", "Last working day"): not the notice period in days.
  [/last working (day|date)/, 'lastWorkingDay'],
  [/(start|joining|availability|available from) date|date (of joining|you can (start|join))|^available from/, 'availableFrom'],
  [/(available|able|ready) to join immediately|join immediately|immediate joiner|immediately available|can you join immediately/, 'noticeDays'],
  [/current availability|availability to (start|join)/, 'saved:start_availability'],
  [/notice period|notice \(?in|how soon can you (join|start)|joining time|available to join|days to join|serving notice|earliest (start|joining)|when can you (join|start)|^notice$/, 'noticeDays'],
  // Experience. Skill-specific questions get their own key per skill; total experience only when nothing narrows it.
  [/^(do|have) you (have )?(any |prior |previous |hands[- ]on |relevant |working )?experience (in|with|of|on|using|working with) (.+)$/, (m) => (detail(m[5]) ? `saved:experience_in_${slug(detail(m[5]))}` : undefined)],
  [/relevant (professional |work |industry )?experience/, 'relevantYoe'],
  [/(?:years?|yrs)\b.*\bexperience\b.*?\b(?:in|with|using|on|as|of|working (?:in|with|on))\s+(.+)$|experience (?:in|with|using|on|as)\s+(.+)$|years of (.+?) experience/, (m) => {
    const d = detail(m[1] ?? m[2] ?? m[3] ?? '');
    return GENERIC_EXPERIENCE.test(d) ? undefined : `saved:skill_years_${slug(d)}`;
  }],
  [/\b(total|overall)\b.*\bexperi|years of (professional |work |industry |full[- ]time )?experience|^(work |total |professional )?experience( \(.*\))?$|\byoe\b|experinece|^experience (in )?(years|yrs)\b/, 'totalYoe'],
  // Current employer and title.
  [/current (company|employer|organi[sz]ation|firm|workplace)|present (company|employer|organi[sz]ation)|currently (working|employed) (at|with|for)|most recent (employer|company)|current or (previous|most recent|last) (employer|company)|(previous|last) employer|firm you'?re (part of|with)|employer name|company name|name of (your )?(current )?(company|employer|organi[sz]ation)/, 'currentCompany'],
  [/^(this is )?(my )?(current|present)( role| job| position)?$|^i (currently )?(work|am working) (here|there)|^i currently work/, 'jobCurrent'],
  [/^(what is |what's |please (share|enter|mention|provide) )?(your )?(current|present) (job )?(title|designation|role|position)\b\s*\??$|current or (previous|most recent|last) (job )?title|most recent (job )?title|^(job )?title$|^designation$/, 'currentTitle'],
  // Location, in the shape asked for.
  [/preferred (work |job |base )?(location|city|cities|place)|location preference|where would you like to (work|be based)|(preferred|desired) (work )?location/, 'preferredLocation'],
  [/city and state|city, state|city\/state/, 'location'],
  [/countr(y|ies) .*(anticipate|plan|intend|expect)\w* (to )?work/, 'country'],
  [/countr(y|ies) (where|in which) you (currently )?(reside|live|are based|are located)|country of residence|^(current )?country( ?\/ ?region)?( of residence)?$|residing country|which country (do|are) you/, 'country'],
  [/^state\b|state\/province|^province|state of residence/, 'location'],
  [/location \(city\)|^city\b|current city|city of residence|which city (do|are) you|^home ?town/, 'city'],
  [/current location|^location$|^your location|where are you (currently )?(located|based)|primary residence|place of residence|residential (location|city)|where do you (currently )?live|^current address$|^location \(/, 'location'],
  [/home address|street address|^address( line)?/, 'address'],
  // Work arrangement: one key per city or day count, since the answer differs.
  [/office|on-?site|in-person|hybrid/, (_m, l) => {
    if (/remote/.test(l) && !/office|on-?site/.test(l)) return undefined;
    const city = cityIn(l);
    if (city) return `saved:office_in_${slug(city)}`;
    const days = l.match(/(\d)\s*(?:days?|x)\s*(?:a|per|in a|\/)\s*week/);
    return days ? `saved:office_${days[1]}_days_a_week` : 'saved:office_ok';
  }],
  [/work remotely|remote (work|location|role)|work from home/, 'saved:remote_preference'],
  [/relocat/, (_m, l) => (cityIn(l) ? `saved:relocate_to_${slug(cityIn(l)!)}` : 'willingToRelocate')],
  [/rotational shift|rotating shift|24 ?x ?7|24\/7/, 'saved:rotational_shift_ok'],
  [/night shift|(namer|north american?|us|uk|emea|est|pst) (hours|time ?zone|shift)|\d ?pm to \d/, 'saved:night_shift_ok'],
  [/career stage/, 'saved:career_stage'],
  [/current industry|^industry$/, 'saved:industry'],
  [/(highest|level of) (education|qualification|degree)|highest degree/, 'degree'],
];

/** The canonical key a label asks for, or null when no rule knows it. */
export function canonicalKey(label: string): string | null {
  const l = cleanLabel(label);
  // Essay prompts that mention "your current role" or "office" ask for writing, not a field.
  if (!l || FREE_TEXT.test(l)) return null;
  for (const [re, key] of RULES) {
    const m = l.match(re);
    if (!m) continue;
    const k = typeof key === 'function' ? key(m, l) : key;
    if (k) return k;
  }
  return null;
}

/** Option lists that make a question an acknowledgement or a legal declaration, whatever its label says. */
export const isConsentOptions = (options: string[]) =>
  options.length > 0 && options.length <= 2 && options.some((o) => /^(i )?(agree|acknowledge|accept|confirm|consent)|acknowledged|i agree/i.test(o.trim())) ||
  options.some((o) => /cuba|iran|north korea|crimea|sanction/i.test(o));
