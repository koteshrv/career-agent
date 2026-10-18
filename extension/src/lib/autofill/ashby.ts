import { CandidateProfile, AutofillResult } from '../../types';
import { setNativeValue } from './helpers';
import { fillWorkAuth } from './profile-fields';
import { canonicalKey } from './canonical';

/** One Ashby question block (jobs.ashbyhq.com renders `_fieldEntry_<hash> ashby-application-form-field-entry`). */
const ENTRY = '.ashby-application-form-field-entry, [class*="_fieldEntry_"], div[class*="FormEntry"], div[class*="FormField"], [data-qa*="custom-question"]';

export function autofillAshby(profile: CandidateProfile, doc: Document = document, jobCountry?: string | null): AutofillResult {
  let fieldsFilled = 0;
  const details: Record<string, string> = {};
  const fill = (el: HTMLInputElement | HTMLTextAreaElement | null, value: string | undefined, field: string) => {
    if (!el || !value || el.value) return false;
    setNativeValue(el, value);
    fieldsFilled++;
    details[field] = value;
    return true;
  };
  const q = (sel: string) => doc.querySelector<HTMLInputElement>(sel);

  const fullName = `${profile.firstName} ${profile.lastName}`.trim();
  const first = q('input[name="firstName"], input[data-qa="first-name-field"]');
  const last = q('input[name="lastName"], input[data-qa="last-name-field"]');
  fill(first, profile.firstName, 'First Name');
  fill(last, profile.lastName, 'Last Name');
  // Ashby's system name field is one "Name" input.
  if (!first && !last) fill(q('input[name="_systemfield_name"], input[name="name"], input[data-qa="name-field"]'), fullName, 'Full Name');
  fill(q('input[name="_systemfield_email"], input[name="email"], input[data-qa="email-field"], input[type="email"]'), profile.email, 'Email');
  fill(q('input[name="phoneNumber"], input[name="phone"], input[data-qa="phone-field"], input[type="tel"]'), profile.phone, 'Phone');
  // The location combobox (no name) is picked from its options by the shared question pass.
  fill(q('input[name="location"]:not([role="combobox"]), input[data-qa="location-field"]'), profile.location, 'Location');

  // Links and work authorization by each block's own label (custom fields are named by UUID).
  const entries = Array.from(doc.querySelectorAll(ENTRY));
  const links: Record<string, [string | undefined, string]> = {
    linkedin_url: [profile.linkedinUrl, 'LinkedIn'],
    github_url: [profile.githubUrl, 'GitHub'],
    portfolio_url: [profile.portfolioUrl, 'Portfolio'],
  };
  for (const entry of entries) {
    const labelEl = entry.querySelector('label[for], label, [class*="question-title"], [class*="label"]');
    const label = labelEl?.textContent?.trim() || '';
    const forId = labelEl?.getAttribute('for');
    const input = (forId ? doc.getElementById(forId) : null) as HTMLInputElement | null;
    const link = links[canonicalKey(label) ?? ''];
    if (link && input && (input.tagName === 'INPUT' || input.tagName === 'TEXTAREA')) fill(input, link[0], link[1]);
    const wa = fillWorkAuth(entry, label, profile, jobCountry);
    if (wa) {
      fieldsFilled++;
      details[wa.field] = wa.yes ? 'Yes' : 'No';
    }
  }
  if (!entries.length) {
    fill(q('input[name*="linkedin" i], input[data-qa*="linkedin" i], input[placeholder*="linkedin.com" i]'), profile.linkedinUrl, 'LinkedIn');
    fill(q('input[name*="github" i], input[data-qa*="github" i], input[placeholder*="github.com" i]'), profile.githubUrl, 'GitHub');
    fill(q('input[name*="website" i], input[name*="portfolio" i], input[data-qa*="website" i], input[data-qa*="portfolio" i]'), profile.portfolioUrl, 'Portfolio');
  }

  return {
    success: fieldsFilled > 0,
    fieldsFilled,
    atsType: 'ashby',
    message: fieldsFilled > 0
      ? `Autofilled ${fieldsFilled} fields in Ashby application!`
      : 'No compatible Ashby form fields found on this page.',
    details,
  };
}
