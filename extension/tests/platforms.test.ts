import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadForm, visibleValue as vv, checkedLabel, PDF } from './forms.helper';
import { executeAutofill } from '../src/lib/autofill';
import { sanitizeProfile } from '../src/lib/sanitize';
import { detectPlatform } from '../src/lib/autofill/platform';

/**
 * Per-platform autofill on hand-written approximations of each ATS's apply markup (tests/fixtures/platforms; NOT captured
 * pages). Every row is one field: its control type, how to read what the user would see, and what it must hold afterwards
 * (null: it must stay empty: EEO, consent, PAN/Aadhaar, answers the profile cannot know). The table printed at the end
 * is the fill rate by control type.
 */
const profile = sanitizeProfile({
  firstName: 'Arjun', lastName: 'Rao', email: 'arjun@example.com', phone: '9845012345', location: 'Bengaluru, Karnataka, India',
  linkedinUrl: 'https://linkedin.com/in/arjun', workAuthorization: 'INDIAN_CITIZEN', requiresSponsorship: true,
  currentCtcFixedLpa: 18, currentCtcVariableLpa: 2, expectedCtcLpa: 26, noticePeriodDays: 60, totalExperienceYears: 4.5, currentCompany: 'Finlytics',
  education: [{ id: 'e1', institution: 'NIT Trichy', degree: 'B.Tech', fieldOfStudy: 'Computer Science', graduationYear: '2019' }],
  preferredCities: ['Pune', 'Bengaluru'],
});
const noAI = async () => [];
type Row = [type: string, read: (d: Document) => string, expected: string | RegExp | null];
type Case = { name: string; platform: string; url: string; file: string; rows: Row[]; job?: { company: string; location: string } };
const val = (sel: string) => (d: Document) => vv(d, sel);
const files = (sel: string) => (d: Document) => ((d.querySelector(sel) as HTMLInputElement).files?.length ? 'attached' : '');
const deep = (sel: string) => (d: Document) => {
  for (const h of Array.from(d.querySelectorAll('*'))) { const el = h.shadowRoot?.querySelector(sel) as HTMLInputElement | null; if (el) return el.tagName === 'SELECT' ? (el as unknown as HTMLSelectElement).value : el.type === 'file' ? (el.files?.length ? 'attached' : '') : el.value; }
  return '';
};

const CASES: Case[] = [
  { name: 'Workday', platform: 'workday', url: 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Bengaluru/Senior-Engineer_R12345/apply/applyManually', file: 'workday.html', job: { company: 'Acme', location: 'Bengaluru, India' }, rows: [
    ['text', val('#name--legalName--firstName'), 'Arjun'], ['text', val('#name--legalName--lastName'), 'Rao'], ['text', val('#email--emailAddress'), 'arjun@example.com'],
    ['text', val('#phone--phoneNumber'), '9845012345'], ['text', val('#address--city'), 'Bengaluru'],
    ['listbox', val('#countryDropdown'), 'India'], ['listbox', val('#phone--phoneType'), 'Mobile'], ['listbox', val('#source--source'), null],
    ['radio', (d) => checkedLabel(d, 'prevWorker'), 'No'], ['never', (d) => String((d.getElementById('ack') as HTMLInputElement).checked), 'false'],
    ['file', files('#resume-in'), 'attached'] ] },
  { name: 'Oracle Recruiting Cloud', platform: 'oracle', url: 'https://eoxx.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/1234/apply', file: 'oracle.html', rows: [
    ['text', val('[id="firstName|input"]'), 'Arjun'], ['text', val('[id="lastName|input"]'), 'Rao'], ['text', val('[id="email|input"]'), 'arjun@example.com'], ['text', val('[id="phone|input"]'), '9845012345'],
    ['combobox', val('[id="country|input"]'), 'India'], ['text', val('[id="city|input"]'), 'Bengaluru'],
    ['text', val('[id="q1|input"]'), '4.5'], ['text', val('[id="q2|input"]'), /^60/], ['text', val('[id="q3|input"]'), /^26/],
    ['combobox', val('[id="q4|input"]'), "Bachelor's Degree"], ['never', val('[id="q5|input"]'), ''],
    ['radio', (d) => checkedLabel(d, 'q6'), 'Yes'], ['file', files('#resume-in'), 'attached'] ] },
  { name: 'SuccessFactors', platform: 'successfactors', url: 'https://career5.successfactors.eu/portalcareer?company=acme&career_job_req_id=12345&career_ns=job_application', file: 'successfactors.html', rows: [
    ['text', val('#firstName'), 'Arjun'], ['text', val('#lastName'), 'Rao'], ['text', val('#emailAddress'), 'arjun@example.com'], ['text', val('#cellPhone'), '9845012345'],
    ['select', val('#country'), 'India'], ['text', val('#city'), 'Bengaluru'], ['select', val('#q_edu'), "Bachelor's Degree"], ['select', val('#q_notice'), '31 - 60 days'],
    ['select', val('#q_reloc'), null], ['never', val('#q_gender'), ''], ['never', val('#q_aadhaar'), ''], ['file', files('#resumeUpload'), 'attached'] ] },
  { name: 'SmartRecruiters', platform: 'smartrecruiters', url: 'https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/3f2b8c1e-1111-2222-3333-444455556666', file: 'smartrecruiters.html', rows: [
    ['text', deep('#first'), 'Arjun'], ['text', deep('#last'), 'Rao'], ['text', deep('#mail'), 'arjun@example.com'], ['text', deep('#tel'), '9845012345'],
    ['text', deep('#city'), 'Bengaluru'], ['text', deep('#cc'), 'Finlytics'], ['text', deep('#li'), 'https://linkedin.com/in/arjun'],
    ['select', deep('#sel'), 'Yes'], ['select', deep('#sel2'), null], ['textarea', deep('#why'), ''], ['file', deep('#cv'), 'attached'] ] },
  { name: 'PeopleStrong (Angular Material)', platform: 'peoplestrong', url: 'https://acme.peoplestrong.com/job/jobDetails/1234/apply', file: 'peoplestrong.html', rows: [
    ['text', val('#mat-input-0'), 'Arjun'], ['text', val('#mat-input-1'), 'Rao'], ['text', val('#mat-input-2'), 'arjun@example.com'], ['text', val('#mat-input-3'), '9845012345'],
    ['text', val('#mat-input-4'), '4.5'], ['text', val('#mat-input-5'), /^20/], ['text', val('#mat-input-6'), /^26/],
    ['mat-select', val('#mat-select-0'), '60 Days'], ['mat-select', val('#mat-select-1'), 'Pune'], ['radio', (d) => checkedLabel(d, 'reloc'), null], ['file', files('#cv'), 'attached'] ] },
  { name: 'Phenom', platform: 'phenom', url: 'https://careers.acme.com/global/en/apply?jobSeqNo=ACME12345&step=1', file: 'phenom.html', rows: [
    ['text', val('#firstName'), 'Arjun'], ['text', val('#lastName'), 'Rao'], ['text', val('#email'), 'arjun@example.com'], ['text', val('#phone'), '9845012345'],
    ['combobox', val('#location'), /^Bengaluru/], ['select', val('#country'), 'India'], ['select', val('#exp'), '2-4 years'], ['text', val('#grad'), '2019'],
    ['never', val('#gender'), ''], ['radio', (d) => checkedLabel(d, 'prior'), 'No'], ['never', (d) => String((d.querySelector('[name=consent]') as HTMLInputElement).checked), 'false'], ['file', files('#cv'), 'attached'] ] },
  { name: 'Workable', platform: 'workable', url: 'https://apply.workable.com/acme/j/ABCDEF1234/apply/', file: 'workable.html', rows: [
    ['text', val('#firstname'), 'Arjun'], ['text', val('#lastname'), 'Rao'], ['text', val('#email'), 'arjun@example.com'], ['text', val('#phone'), '9845012345'],
    ['radio', (d) => checkedLabel(d, 'QA_1'), 'No'], ['text', val('#qa2'), /^60/], ['textarea', val('#qa3'), ''], ['never', (d) => String((d.querySelector('[name=QA_4]') as HTMLInputElement).checked), 'false'], ['file', files('#resume'), 'attached'] ] },
  { name: 'JazzHR (applytojob)', platform: 'jazzhr', url: 'https://acme.applytojob.com/apply/AbCdEf1234/Senior-Engineer', file: 'jazzhr.html', rows: [
    ['text', val('#resumator-firstname-value'), 'Arjun'], ['text', val('#resumator-lastname-value'), 'Rao'], ['text', val('#resumator-email-value'), 'arjun@example.com'], ['text', val('#resumator-phone-value'), '9845012345'],
    ['text', val('#resumator-city-value'), 'Bengaluru'], ['text', val('#resumator-linkedin-value'), 'https://linkedin.com/in/arjun'], ['select', val('#resumator-question_1'), 'No'], ['select', val('#resumator-question_2'), 'Yes'],
    ['never', val('#resumator-eeoc-gender'), ''], ['never', val('#resumator-eeoc-veteran'), ''], ['file', files('#resumator-resume-value'), 'attached'] ] },
  { name: 'Darwinbox', platform: 'darwinbox', url: 'https://acme.darwinbox.in/ms/candidatev2/main/careers/apply/a1b2c3d4e5f6', file: 'darwinbox.html', rows: [
    ['text', val('[name=first_name]'), 'Arjun'], ['text', val('[name=last_name]'), 'Rao'], ['text', val('[name=email]'), 'arjun@example.com'], ['text', val('[name=mobile]'), '9845012345'],
    ['text', val('[name=location]'), /Bengaluru/], ['text', val('[name=total_exp]'), '4.5'], ['text', val('[name=cctc]'), /^20/], ['text', val('[name=ectc]'), /^26/], ['text', val('[name=notice]'), '60'],
    ['select', val('[name=qual]'), 'B.E./B.Tech'], ['text', val('[name=grad_year]'), '2019'], ['never', val('[name=pan]'), ''], ['radio', (d) => checkedLabel(d, 'reloc'), null], ['file', files('[name=resume]'), 'attached'] ] },
  { name: 'Keka', platform: 'keka', url: 'https://acme.keka.com/careers/jobdetails/12345', file: 'keka.html', rows: [
    ['text', val('[formcontrolname=firstName]'), 'Arjun'], ['text', val('[formcontrolname=lastName]'), 'Rao'], ['text', val('[formcontrolname=email]'), 'arjun@example.com'], ['text', val('[formcontrolname=phone]'), '9845012345'],
    ['text', val('[formcontrolname=currentLocation]'), /Bengaluru/], ['text', val('[formcontrolname=exp]'), '4.5'], ['text', val('[formcontrolname=cctc]'), '20'], ['text', val('[formcontrolname=ectc]'), '26'],
    ['combobox', val('#notice'), '30 to 60 days'], ['file', files('[formcontrolname=resume]'), 'attached'] ] },
  { name: 'Teamtailor', platform: 'teamtailor', url: 'https://acme.teamtailor.com/jobs/4012345-senior-engineer/applications/new', file: 'teamtailor.html', rows: [
    ['text', val('#candidate_first_name'), 'Arjun'], ['text', val('#candidate_last_name'), 'Rao'], ['text', val('#candidate_email'), 'arjun@example.com'], ['text', val('#candidate_phone'), '9845012345'],
    ['text', val('#candidate_linkedin'), 'https://linkedin.com/in/arjun'], ['text', val('#answers_2'), 'Pune'], ['radio', (d) => checkedLabel(d, 'answers[1]'), null], ['textarea', val('#answers_4'), ''],
    ['never', (d) => String((d.querySelector('[name=gdpr]') as HTMLInputElement).checked), 'false'], ['file', files('#candidate_resume'), 'attached'] ] },
  { name: 'iCIMS', platform: 'icims', url: 'https://careers-acme.icims.com/jobs/12345/senior-engineer/job?mobile=false&needsRedirect=false', file: 'icims.html', rows: [
    ['text', val('[id="PersonProfileFields.FirstName"]'), 'Arjun'], ['text', val('[id="PersonProfileFields.LastName"]'), 'Rao'], ['text', val('[id="PersonProfileFields.Email"]'), 'arjun@example.com'], ['text', val('[id="PersonProfileFields.PhoneNumber"]'), '9845012345'],
    ['text', val('[id="PersonProfileFields.AddressCity"]'), 'Bengaluru'], ['select', val('[id="PersonProfileFields.AddressCountry"]'), 'India'], ['select', val('#q_edu'), "Bachelor's Degree"],
    ['select', val('#q_auth'), 'No'], ['select', val('#q_spons'), 'Yes'], ['never', val('#q_race'), ''], ['file', files('#resume'), 'attached'] ] },
];

const stats: Record<string, Record<string, [number, number]>> = {};
for (const c of CASES) {
  describe(c.name, () => {
    it('is detected, fills what the profile knows by control type, and leaves the rest', async () => {
      const { doc } = loadForm(`platforms/${c.file}`, c.url);
      assert.equal(detectPlatform(c.url, doc), c.platform);
      const r = await executeAutofill(profile, c.url, doc, { resume: PDF, mapLabels: noAI, ...(c.job ? { job: c.job } : {}) });
      assert.ok(r.fieldReports!.every((x) => x.ats === c.platform), 'every report names the platform');
      const bad: string[] = [];
      for (const [type, read, expected] of c.rows) {
        const got = read(doc);
        const want = expected ?? '';
        const ok = want instanceof RegExp ? want.test(got) : got === want;
        if (type !== 'never' && expected !== null) {
          const s = ((stats[c.name] ??= {})[type] ??= [0, 0]);
          s[1]++;
          if (ok) s[0]++;
        }
        if (!ok) bad.push(`${type}: expected ${String(expected)} got "${got}"`);
      }
      assert.deepEqual(bad, []);
    });
  });
}

describe('fill rate by control type', () => {
  it('prints the table', () => {
    const lines = Object.entries(stats).map(([n, t]) => `${n.padEnd(34)} ${Object.entries(t).map(([k, [a, b]]) => `${k} ${a}/${b}`).join('  ')}`);
    console.log(`\n${lines.join('\n')}\n`);
  });
});

describe('platform detection by host', () => {
  it('names the ATS behind a URL, "custom" for a company\'s own form', () => {
    const d = loadForm('platforms/workable.html', 'https://x.com/').doc;
    const blank = new (d.defaultView!.DOMParser)().parseFromString('<html><body><form><input></form></body></html>', 'text/html');
    const host = (u: string) => detectPlatform(u, blank);
    assert.equal(host('https://boards.greenhouse.io/embed/job_app?for=acme&token=1'), 'greenhouse');
    assert.equal(host('https://acme.wd3.myworkdayjobs.com/x'), 'workday');
    assert.equal(host('https://ejxx.fa.em2.oraclecloud.com/hcmUI/CandidateExperience'), 'oracle');
    assert.equal(host('https://jobs.smartrecruiters.com/Acme/1'), 'smartrecruiters');
    assert.equal(host('https://acme.taleo.net/careersection/2/jobdetail.ftl'), 'taleo');
    assert.equal(host('https://acme.zohorecruit.in/jobs/Careers/1'), 'zohorecruit');
    assert.equal(host('https://careers.acme.com/apply'), 'custom');
  });
});
