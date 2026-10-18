import { CandidateProfile, AutofillResult } from '../../types';
import { setNativeValue } from './helpers';
import { fillWorkAuth } from './profile-fields';

export function autofillGreenhouse(profile: CandidateProfile, doc: Document = document, jobCountry?: string | null): AutofillResult {
  let fieldsFilled = 0;
  const details: Record<string, string> = {};

  // 1. First Name
  const firstNameInput = doc.querySelector<HTMLInputElement>(
    '#first_name, input[name="job_application[first_name]"], input[autocomplete="given-name"]'
  );
  if (firstNameInput && profile.firstName) {
    setNativeValue(firstNameInput, profile.firstName);
    fieldsFilled++;
    details['First Name'] = profile.firstName;
  }

  // 2. Last Name
  const lastNameInput = doc.querySelector<HTMLInputElement>(
    '#last_name, input[name="job_application[last_name]"], input[autocomplete="family-name"]'
  );
  if (lastNameInput && profile.lastName) {
    setNativeValue(lastNameInput, profile.lastName);
    fieldsFilled++;
    details['Last Name'] = profile.lastName;
  }

  // 3. Email
  const emailInput = doc.querySelector<HTMLInputElement>(
    '#email, input[name="job_application[email]"], input[type="email"]'
  );
  if (emailInput && profile.email) {
    setNativeValue(emailInput, profile.email);
    fieldsFilled++;
    details['Email'] = profile.email;
  }

  // 4. Phone
  const phoneInput = doc.querySelector<HTMLInputElement>(
    '#phone, input[name="job_application[phone]"], input[type="tel"]'
  );
  if (phoneInput && profile.phone) {
    setNativeValue(phoneInput, profile.phone);
    fieldsFilled++;
    details['Phone'] = profile.phone;
  }

  // 5. Location
  const locationInput = doc.querySelector<HTMLInputElement>(
    '#job_application_location, input[name="job_application[location]"]'
  );
  if (locationInput && profile.location) {
    setNativeValue(locationInput, profile.location);
    fieldsFilled++;
    details['Location'] = profile.location;
  }

  // 6. Custom Questions & Links (LinkedIn, GitHub, Portfolio)
  const allFieldDivs = doc.querySelectorAll('.field, .custom-question, [class*="field-"]');
  allFieldDivs.forEach((field) => {
    const label = field.querySelector('label')?.textContent || '';
    const textInput = field.querySelector<HTMLInputElement>('input[type="text"], input[type="url"]');

    if (textInput) {
      if (/linkedin/i.test(label) && profile.linkedinUrl && !textInput.value) {
        setNativeValue(textInput, profile.linkedinUrl);
        fieldsFilled++;
        details['LinkedIn'] = profile.linkedinUrl;
      } else if (/github/i.test(label) && profile.githubUrl && !textInput.value) {
        setNativeValue(textInput, profile.githubUrl);
        fieldsFilled++;
        details['GitHub'] = profile.githubUrl;
      } else if (/(website|portfolio|personal url)/i.test(label) && profile.portfolioUrl && !textInput.value) {
        setNativeValue(textInput, profile.portfolioUrl);
        fieldsFilled++;
        details['Portfolio'] = profile.portfolioUrl;
      }
    }

    // Work authorization and sponsorship (native select or radios)
    const wa = fillWorkAuth(field, label, profile, jobCountry);
    if (wa) {
      fieldsFilled++;
      details[wa.field] = wa.yes ? 'Yes' : 'No';
    }
  });

  return {
    success: fieldsFilled > 0,
    fieldsFilled,
    atsType: 'greenhouse',
    message: fieldsFilled > 0
      ? `Autofilled ${fieldsFilled} fields in Greenhouse application!`
      : 'No compatible Greenhouse form fields found on this page.',
    details,
  };
}
