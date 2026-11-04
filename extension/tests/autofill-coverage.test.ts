import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import type { CandidateProfile, SavedAnswer } from '../src/types';
import { normalizeQuestion, findSavedAnswer, bankKeyFor } from '../src/lib/answers';
import { canonicalKey } from '../src/lib/autofill/canonical';
import { workAuthAnswer, profileFieldValue } from '../src/lib/autofill/profile-fields';
import { parseRange, pickOption } from '../src/lib/autofill/fields';
import { executeAutofill } from '../src/lib/autofill/index';
import { answersToLearn } from '../src/lib/autofill/learn';
import { countryOf } from '../src/lib/autofill/geo';

const p: CandidateProfile = {
  firstName: 'Arjun', lastName: 'Rao', email: 'arjun@example.com', phone: '+91 98450 12345', location: 'Bengaluru, Karnataka, India',
  linkedinUrl: 'https://linkedin.com/in/arjun', githubUrl: 'https://github.com/arjun', portfolioUrl: 'https://arjun.dev',
  workAuthorization: 'US_CITIZEN', requiresSponsorship: false, currentCtcLpa: '18', expectedCtcLpa: '26', noticeDays: '60', totalYoe: '4.5',
  currentCompany: 'Finlytics Technologies',
  experiences: [{ id: '1', company: 'Finlytics Technologies', role: 'Senior Software Engineer', startDate: '2022', endDate: '', current: true, description: '' }],
};
const perCountry: CandidateProfile = { ...p, workAuthByCountry: { IN: 'citizen', US: 'needs_sponsorship' } };

function page(html: string, url: string) {
  const d = new JSDOM(`<!doctype html><body>${html}</body>`, { url, pretendToBeVisual: true });
  const w = d.window as unknown as Record<string, unknown>;
  for (const k of ['HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLElement']) (globalThis as Record<string, unknown>)[k] = w[k];
  // jsdom has no DataTransfer and a read-only input.files; stand-ins so the resume attach runs as in Chrome.
  const store = new WeakMap();
  w.DataTransfer = class { files: unknown[] = []; items = { add: (f: unknown) => this.files.push(f) }; };
  Object.defineProperty((d.window as unknown as { HTMLInputElement: { prototype: object } }).HTMLInputElement.prototype, 'files', { configurable: true, get() { return store.get(this) || []; }, set(v) { store.set(this, v); } });
  return d.window.document;
}
const val = (doc: Document, sel: string) => (doc.querySelector(sel) as HTMLInputElement).value;
const saved = (q: string, a: string): Record<string, SavedAnswer> => ({ [bankKeyFor(q)]: { question: q, answer: a, updatedAt: '', key: canonicalKey(q) ?? undefined } });

describe('Answer bank: canonical keys, never similarity', () => {
  it('no longer reuses a current CTC for an expected CTC, or a location for compensation', () => {
    assert.equal(findSavedAnswer(saved('Current CTC (In Lakhs - INR)', '18'), 'Expected CTC (In Lakhs - INR)'), null);
    assert.equal(findSavedAnswer(saved('What is your current location?', 'Bengaluru'), "What's your current compensation?"), null);
    assert.equal(findSavedAnswer(saved('Are you willing to work from office in Bengaluru?', 'Yes'), 'Are you willing to work from office in Chennai?'), null);
  });
  it('reuses one answer across wordings of the same key, and keeps exact-question matching', () => {
    const b = saved('How did you hear about this opportunity?', 'LinkedIn');
    assert.equal(findSavedAnswer(b, 'How did you learn about this job?')?.answer, 'LinkedIn');
    assert.equal(findSavedAnswer(b, 'How did you come to know about Sigmoid?')?.answer, 'LinkedIn');
    assert.equal(findSavedAnswer(saved('Are you willing to work from office in Bangalore?', 'Yes'), 'Comfortable working on-site from Bengaluru?')?.answer, 'Yes');
    const q = 'What is the one word that comes to your mind when you think of Sigmoid?';
    assert.equal(findSavedAnswer(saved(q, 'Data'), `${q} *`)?.answer, 'Data');
    assert.equal(normalizeQuestion('Describe a project (optional)'), 'describe a project');
  });
});

describe('Rule fixes from the measured run', () => {
  it('"require a work permit, visa or right to work support" is the sponsorship question', () => {
    const q = 'Do you, now or in the future, require a work permit, visa, or additional right to work support for the country where you are applying to work?';
    assert.deepEqual(workAuthAnswer(q, p), { field: 'Requires Sponsorship', yes: false });
  });
  it('relatives at the company are not the current company', () => {
    assert.equal(profileFieldValue('Do you have any relatives or close family members currently employed with Druva?', p), null);
    assert.equal(canonicalKey('Are you associated with anyone at Contentstack (family member, significant other)?'), 'user');
  });
  it('compensation wordings', () => {
    assert.equal(profileFieldValue('What is your expected fixed compensation (LPA)?', p)?.value, '26');
    assert.equal(profileFieldValue('What are your compensation expectations for this role?', p)?.value, '26 LPA');
    assert.equal(profileFieldValue("What's your current compensation?", p)?.value, '18 LPA');
    assert.equal(profileFieldValue('Kindly share your current CTC.', p)?.value, '18 LPA');
  });
  it('skill-specific years of experience never get total experience', () => {
    for (const q of ['How many years of experience do you have in backend software development?', 'How many years of People Management experience do you have?', 'Total years of experience in Technical Support / Production Support - L2', 'Total Experience in SaaS Sales']) {
      assert.equal(profileFieldValue(q, p), null, q);
      assert.match(canonicalKey(q) ?? '', /^saved:skill_years_/, q);
    }
    assert.equal(profileFieldValue('Total years of professional experience?', p)?.value, '4.5');
    assert.equal(profileFieldValue('Total Experinece', p)?.value, '4.5');
  });
  it('maps the missed labels', () => {
    const k = (l: string) => canonicalKey(l);
    assert.equal(k('Preferred First Name'), 'firstName');
    assert.equal(k('Please list your most recent Employer here.'), 'currentCompany');
    assert.equal(k("Current firm you're part of?"), 'currentCompany');
    assert.equal(k('Who is your current or previous employer?'), 'currentCompany');
    assert.equal(k('Current Designation'), 'currentTitle');
    assert.equal(k('Top 3 achievements in your current role'), null);
    assert.equal(k('Please select the country where you currently reside.'), 'country');
    assert.equal(k('How did you learn about this opportunity with Atlan?'), 'saved:source_how_heard');
    assert.equal(k('Have you ever worked for Thoughtworks before?'), 'saved:worked_here_before');
    assert.equal(k('LinkedIn Url'), 'linkedinUrl');
    assert.equal(k('Have you used GenAI tools such as Cursor, Windsurf, GitHub Copilot, or ChatGPT in your development workflow? How?'), null);
    assert.equal(k('Online privacy notice'), 'consent');
    assert.equal(k('Sex'), 'eeo:gender');
  });
  it('range dropdowns pick the option that holds the value', () => {
    assert.deepEqual(parseRange('31-60 Days'), [31, 60]);
    const pick = (opts: string[], num: number) => opts[pickOption(opts, { text: String(num), num })];
    assert.equal(pick(['Immediate', '0-30 Days', '31-60 Days', '61-90 Days', 'More than 90 Days'], 60), '31-60 Days');
    assert.equal(pick(['Fresher', '0-1 Years', '1+ Years', '2+ Years', '3+ Years', '4+ Years', '5+ Years'], 4.5), '4+ Years');
    assert.equal(pick(['0 to 10 L', '10 to 20 L', '20 to 30 L'], 18), '10 to 20 L');
    assert.equal(pick(['Under 10L OTE', '10-15L OTE', '16-20L OTE', 'Above 25L OTE'], 18), '16-20L OTE');
    assert.equal(pickOption(['Under 15L', '15-20L'], { text: '22', num: 22 }), -1);
  });
});

describe('Work authorization by country', () => {
  const auth = 'Are you legally authorized to work in the country in which you are applying?';
  const sponsor = 'Will you now or in the future require sponsorship?';
  it('answers for the job country, and leaves it empty when the country is unknown or unset', () => {
    assert.deepEqual(workAuthAnswer(auth, perCountry, 'IN'), { field: 'Work Authorized', yes: true });
    assert.deepEqual(workAuthAnswer(sponsor, perCountry, 'IN'), { field: 'Requires Sponsorship', yes: false });
    assert.deepEqual(workAuthAnswer(sponsor, perCountry, 'US'), { field: 'Requires Sponsorship', yes: true });
    assert.equal(workAuthAnswer(auth, perCountry, 'US'), null, 'needing sponsorship never answers "authorized: No"');
    assert.equal(workAuthAnswer(auth, perCountry, null), null);
    assert.equal(workAuthAnswer(auth, perCountry, 'DE'), null);
    // The question's own country wins over the job's.
    assert.deepEqual(workAuthAnswer('Will you require sponsorship to work in the United States?', perCountry, 'IN'), { field: 'Requires Sponsorship', yes: true });
  });
  it('reads the job country from posting locations', () => {
    assert.equal(countryOf('Bangalore, IND; Mohali, IND'), 'IN');
    assert.equal(countryOf('SpotDraft HQ, Bengaluru'), 'IN');
    assert.equal(countryOf('San Francisco, CA'), 'US');
    assert.equal(countryOf('Tell us about yourself'), null);
    assert.equal(countryOf('Bengaluru or New York'), null);
  });
});

// Live jobs.ashbyhq.com markup (SpotDraft), trimmed, plus a Boolean question.
const ASHBY = `<div id="form">
<div class="_autofillPane_5yu8i_448 ashby-application-form-autofill-pane"><div class="_root_xd2v0_1 ashby-application-form-autofill-input-root"><input type="file" accept=".pdf"><div><h3 class="ashby-application-form-autofill-input-title">Autofill from resume</h3><p>Upload your resume here to autofill key application fields.</p><button>Upload file</button></div></div></div>
<div class="ashby-application-form-container">
<div class="_fieldEntry_1e3gg_28 ashby-application-form-field-entry"><label class="ashby-application-form-question-title" for="_systemfield_name">Name</label><div><input placeholder="Type here..." name="_systemfield_name" required id="_systemfield_name" type="text"></div></div>
<div class="_fieldEntry_1e3gg_28 ashby-application-form-field-entry"><label for="_systemfield_email">Email</label><div><input name="_systemfield_email" id="_systemfield_email" type="email"></div></div>
<div class="_fieldEntry_1e3gg_28 ashby-application-form-field-entry"><label for="_systemfield_resume">Resume</label><div class="ashby-application-form-input-file"><input type="file" id="_systemfield_resume" required><div><button><span>Upload File</span></button><p>or drag and drop here</p></div></div></div>
<div class="_fieldEntry_1e3gg_28 ashby-application-form-field-entry"><label for="u1">Linkedin</label><div><input placeholder="https://example.com..." name="3d276bb4" id="u1" type="url"></div></div>
<div class="_fieldEntry_1e3gg_28 ashby-application-form-field-entry"><label for="u2">Github Url</label><div><input name="9a1" id="u2" type="text"></div></div>
<div class="_fieldEntry_1e3gg_28 ashby-application-form-field-entry"><label for="_systemfield_location">Location</label><div class="_inputContainer_d7ago_28"><input class="ashby-application-form-input-autocomplete" placeholder="Start typing..." role="combobox" aria-expanded="false" value=""><button></button></div></div>
<div class="_fieldEntry_1e3gg_28 ashby-application-form-field-entry"><label for="b1">Are you currently eligible to work in the country to which you are applying?</label><div class="_yesno_1e3gg_1"><button type="button" class="_option_x">Yes</button><button type="button" class="_option_x">No</button></div><input type="checkbox" name="b1" id="b1" hidden></div>
<div class="_fieldEntry_1e3gg_28 ashby-application-form-field-entry"><label for="v">How did you learn about this opportunity with Atlan?</label><div><span><input type="radio" name="v" id="v-0"><label for="v-0">Company Website</label></span><span><input type="radio" name="v" id="v-1"><label for="v-1">LinkedIn</label></span><span><input type="radio" name="v" id="v-2"><label for="v-2">Other</label></span></div></div>
<div class="_fieldEntry_1e3gg_28 ashby-application-form-field-entry"><label for="pn">Privacy Notice</label><div><span><input type="checkbox" name="pn" id="pn-0"><label for="pn-0">Acknowledge/ Confirm</label></span></div></div>
</div></div>`;

function wireAshby(doc: Document) {
  for (const b of Array.from(doc.querySelectorAll('._yesno_1e3gg_1 button'))) b.addEventListener('click', () => b.classList.add('_active_x'));
  const input = doc.querySelector<HTMLInputElement>('.ashby-application-form-input-autocomplete')!;
  input.addEventListener('input', () => {
    input.parentElement!.querySelector('[role=listbox]')?.remove();
    const list = doc.createElement('div');
    list.setAttribute('role', 'listbox');
    for (const o of ['Bengaluru Rural, Karnataka, India', 'Bengaluru, Karnataka, India'].filter((o) => input.value && o.toLowerCase().includes(input.value.toLowerCase()))) {
      const el = doc.createElement('div');
      el.setAttribute('role', 'option');
      el.textContent = o;
      el.addEventListener('click', () => (input.value = o));
      list.appendChild(el);
    }
    input.parentElement!.appendChild(list);
  });
}

describe('Ashby', () => {
  const resume = { name: 'cv.pdf', type: 'application/pdf', size: 4, data: Buffer.from('%PDF').toString('base64'), updatedAt: '' };
  it('fills name, links by label, Yes/No buttons, location, and puts the resume in the form field', async () => {
    const doc = page(ASHBY, 'https://jobs.ashbyhq.com/atlan/1/application');
    wireAshby(doc);
    const res = await executeAutofill(perCountry, doc.location.href, doc, { resume, job: { company: 'Atlan', location: 'India' }, answers: saved('How did you hear about us?', 'LinkedIn') });
    assert.equal(val(doc, '#_systemfield_name'), 'Arjun Rao');
    assert.equal(val(doc, '#u1'), p.linkedinUrl);
    assert.equal(val(doc, '#u2'), p.githubUrl);
    assert.equal(val(doc, '.ashby-application-form-input-autocomplete'), 'Bengaluru, Karnataka, India', 'the option that starts with the city');
    assert.ok(doc.querySelector('._yesno_1e3gg_1 button:first-child')!.classList.contains('_active_x'), 'eligible: Yes');
    assert.equal((doc.getElementById('v-1') as HTMLInputElement).checked, true, 'how-heard from the bank, on a radio group');
    assert.equal((doc.getElementById('pn-0') as HTMLInputElement).checked, false, 'consent stays with the user');
    const files = (id: string) => (doc.querySelector(id) as unknown as { files: Array<{ name: string }> }).files;
    assert.equal(files('#_systemfield_resume')[0]?.name, 'cv.pdf');
    assert.equal(files('.ashby-application-form-autofill-input-root input').length, 0, 'not the "Autofill from resume" box');
    assert.ok(res.success);
  });
});

/** react-select lookalike as on job-boards.greenhouse.io. */
function reactSelect(doc: Document, id: string, label: string, options: (typed: string) => string[]) {
  const wrap = doc.createElement('div');
  wrap.className = 'select-shell';
  wrap.innerHTML = `<label id="${id}-label" for="${id}">${label}</label><div class="select__control"><div class="select__value-container"><input id="${id}" role="combobox" aria-required="true" class="select__input"></div></div>`;
  doc.querySelector('form')!.appendChild(wrap);
  const input = wrap.querySelector('input')!;
  input.addEventListener('input', () => {
    wrap.querySelector('[role=listbox]')?.remove();
    const list = doc.createElement('div');
    list.id = `${id}-listbox`;
    list.setAttribute('role', 'listbox');
    for (const o of options(input.value)) {
      const el = doc.createElement('div');
      el.setAttribute('role', 'option');
      el.textContent = o;
      el.addEventListener('click', () => {
        const sv = doc.createElement('div');
        sv.className = 'select__single-value remix-css-1dimb5e-singleValue';
        sv.textContent = o;
        wrap.querySelector('.select__value-container')!.prepend(sv);
        list.remove();
        input.value = '';
      });
      list.appendChild(el);
    }
    input.setAttribute('aria-controls', list.id);
    wrap.appendChild(list);
  });
}

describe('Greenhouse job-boards', () => {
  it('picks the Location (City) option that starts with the city, and range options in selects', async () => {
    const doc = page(`<form id="application-form">
      <label for="np">What is your notice period?</label><select id="np"><option value="">Select...</option><option>Immediate</option><option>0-30 Days</option><option>31-60 Days</option><option>61-90 Days</option></select>
      <label for="tx">Total Professional Experience</label><select id="tx"><option value="">Select...</option><option>Fresher</option><option>3+ Years</option><option>4+ Years</option><option>5+ Years</option></select>
      <label for="cc">What's your current compensation?</label><select id="cc"><option value="">Select...</option><option>0 to 10 L</option><option>10 to 20 L</option></select>
      <label for="wk">Do you currently work for, or have you previously worked for Zscaler?</label><select id="wk"><option value="">Select...</option><option>Yes, I currently work for Zscaler</option><option>No, I have never worked for Zscaler</option></select>
      <label for="pf">Preferred First Name</label><input id="pf" type="text">
      <label for="ct">Current Title</label><input id="ct" type="text">
      <label for="sx">Sex</label><select id="sx"><option value="">Select...</option><option>Male</option><option>Female</option></select>
    </form>`, 'https://job-boards.greenhouse.io/zscaler/jobs/1');
    reactSelect(doc, 'candidate-location', 'Location (City)*', (t) => (t.length < 2 ? [] : ['Bengaluru Rural, Karnataka, India', 'Bengaluru, Karnataka, India', 'Bengal, India'].filter((o) => o.toLowerCase().includes(t.toLowerCase()))));
    await executeAutofill(p, doc.location.href, doc, { job: { company: 'Zscaler', location: 'Bangalore, IND' } });
    const sel = (id: string) => { const s = doc.getElementById(id) as HTMLSelectElement; return s.options[s.selectedIndex].text; };
    assert.equal(doc.querySelector('[class*="singleValue"]')?.textContent, 'Bengaluru, Karnataka, India');
    assert.equal(sel('np'), '31-60 Days');
    assert.equal(sel('tx'), '4+ Years');
    assert.equal(sel('cc'), '10 to 20 L');
    assert.equal(sel('wk'), 'No, I have never worked for Zscaler');
    assert.equal(val(doc, '#pf'), 'Arjun');
    assert.equal(val(doc, '#ct'), 'Senior Software Engineer');
    assert.equal(sel('sx'), 'Select...', 'EEO is never filled by a rule');
  });
  it('"Have you worked for X?" is left alone when X is in the profile', async () => {
    const doc = page(`<form><label for="wk">Have you ever worked for Finlytics before?</label><select id="wk"><option value="">--</option><option>Yes</option><option>No</option></select></form>`, 'https://job-boards.greenhouse.io/finlytics/jobs/1');
    await executeAutofill(p, doc.location.href, doc, { job: { company: 'Finlytics', location: 'Bengaluru' } });
    assert.equal((doc.getElementById('wk') as HTMLSelectElement).value, '');
  });
});

describe('Learning on submit, reuse across control types', () => {
  it('saves what the user picked under canonical keys, never consent, and refills it on another form', async () => {
    const a = page(`<form>
      <label for="h">How did you hear about this opportunity?</label><select id="h"><option value="">--</option><option>LinkedIn</option><option>Naukri</option></select>
      <label for="g">Gender</label><select id="g"><option value="">--</option><option>Male</option><option>Prefer not to say</option></select>
      <fieldset><legend>Do you have experience in DevOps and SRE?</legend><label><input type="radio" name="d" value="y">Yes</label><label><input type="radio" name="d" value="n">No</label></fieldset>
      <label><input type="checkbox" id="c"> I agree to the privacy policy</label>
    </form>`, 'https://jobs.example.com/apply');
    (a.getElementById('h') as HTMLSelectElement).selectedIndex = 2;
    (a.getElementById('g') as HTMLSelectElement).selectedIndex = 2;
    (a.querySelector('input[value="y"]') as HTMLInputElement).checked = true;
    (a.getElementById('c') as HTMLInputElement).checked = true;
    const learned = answersToLearn(a);
    assert.deepEqual(learned.map((l) => [l.key, l.answer]), [['saved:source_how_heard', 'Naukri'], ['eeo:gender', 'Prefer not to say'], ['saved:experience_in_devops_and_sre', 'Yes']]);
    const bank: Record<string, SavedAnswer> = Object.fromEntries(learned.map((l) => [bankKeyFor(l.question, l.key), { question: l.question, answer: l.answer, updatedAt: '', key: l.key ?? undefined }]));

    const b = page(`<form>
      <fieldset><legend>How did you learn about this job?</legend><label><input type="radio" name="s" value="1">Linkedin</label><label><input type="radio" name="s" value="2">Naukri.com</label></fieldset>
      <label for="sx">Sex</label><select id="sx"><option value="">--</option><option>Male</option><option>Female</option><option>I don't wish to answer</option></select>
      <label for="d2">Do you have experience in DevOps and SRE?</label><select id="d2"><option value="">--</option><option>Yes</option><option>No</option></select>
      <label><input type="checkbox" id="c2"> I agree to the privacy policy</label>
    </form>`, 'https://jobs.example.com/apply/2');
    await executeAutofill(p, b.location.href, b, { answers: bank });
    assert.equal((b.querySelector('input[value="2"]') as HTMLInputElement).checked, true);
    assert.equal((b.getElementById('sx') as HTMLSelectElement).value, "I don't wish to answer", 'the saved "decline" choice, by its exact EEO key');
    assert.equal((b.getElementById('d2') as HTMLSelectElement).value, 'Yes');
    assert.equal((b.getElementById('c2') as HTMLInputElement).checked, false);
  });
});

describe('AI mapping hook', () => {
  const html = `<form>
    <label for="cf">Name of the organisation you work for</label><input id="cf" type="text">
    <label for="g">Gender</label><select id="g"><option value="">--</option><option>Male</option></select>
    <label for="why">Why do you want to join?</label><textarea id="why"></textarea>
    <label for="fn">First name</label><input id="fn" type="text">
  </form>`;
  it('asks once per form for the unmapped non-EEO, non-free-text fields, fills from the profile, and marks them', async () => {
    const doc = page(html, 'https://jobs.example.com/apply');
    const calls: string[][] = [];
    const res = await executeAutofill(p, doc.location.href, doc, { mapLabels: async (f) => { calls.push(f.map((x) => x.label)); return f.map(() => 'currentCompany'); } });
    assert.deepEqual(calls, [['Name of the organisation you work for']]);
    const cf = doc.getElementById('cf')!;
    assert.equal((cf as HTMLInputElement).value, 'Finlytics Technologies');
    assert.equal(cf.getAttribute('data-careeragent-ai'), '1');
    assert.equal(cf.getAttribute('title'), 'Mapped by AI, check');
    assert.equal(doc.getElementById('fn')!.hasAttribute('data-careeragent-ai'), false);
    assert.deepEqual(res.learnedLabelKeys, { [normalizeQuestion('Name of the organisation you work for')]: 'currentCompany' });
    // Next time the cache answers; no call.
    const doc2 = page(html, 'https://jobs.example.com/apply');
    let called = false;
    await executeAutofill(p, doc2.location.href, doc2, { labelKeys: res.learnedLabelKeys, mapLabels: async () => { called = true; return []; } });
    assert.equal(called, false);
    assert.equal((doc2.getElementById('cf') as HTMLInputElement).value, 'Finlytics Technologies');
  });
  it('ignores keys it must not act on, and caches nothing when the AI did not answer', async () => {
    const doc = page(html, 'https://jobs.example.com/apply');
    const res = await executeAutofill(p, doc.location.href, doc, { mapLabels: async (f) => f.map(() => 'eeo') });
    assert.equal((doc.getElementById('cf') as HTMLInputElement).value, '');
    assert.deepEqual(res.learnedLabelKeys, { [normalizeQuestion('Name of the organisation you work for')]: '' });
    const res2 = await executeAutofill(p, doc.location.href, page(html, 'https://jobs.example.com/apply'), { mapLabels: async () => [] });
    assert.equal(res2.learnedLabelKeys, undefined);
  });
});

describe('AI mapping: batching, sensitive fields, metadata reports', () => {
  const html = `<form>
    <label for="a">Name of the organisation you work for</label><input id="a" type="text">
    <label for="b">Aadhaar number</label><input id="b" type="text">
    <label for="c">PAN</label><input id="c" type="text">
    <label for="d">Would you consider relocating?</label><input id="d" type="text">
    <label for="e">How did you hear about us?</label><input id="e" type="text">
    <label for="f">Do you consent to background checks?</label><input id="f" type="text">
    <label for="g">Gender</label><select id="g"><option value="">--</option><option>Male</option></select>
  </form>`;
  it('one call with only the non-sensitive unresolved fields, the platform, and an ai_mapped report with no values', async () => {
    const doc = page(html, 'https://boards.greenhouse.io/acme/jobs/4012345?gh_src=x');
    const calls: Array<{ labels: string[]; platform?: string }> = [];
    const res = await executeAutofill(p, doc.location.href, doc, { mapLabels: async (f, platform) => { calls.push({ labels: f.map((x) => x.label), platform }); return f.map(() => 'currentCompany'); } });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].labels, ['Name of the organisation you work for']);
    assert.equal(calls[0].platform, 'greenhouse');
    const r = res.fieldReports!.find((x) => x.reason === 'ai_mapped')!;
    assert.equal(r.canonical, 'currentCompany');
    assert.equal(r.host, 'boards.greenhouse.io');
    assert.equal(r.path, '/acme/jobs/:id');
    assert.ok(!JSON.stringify(res.fieldReports).includes('Finlytics'), 'no profile value in a report');
  });
});

describe('Companies\' own ATSes (captured live markup, trimmed)', () => {
  it('Keka: salary amounts beside an INR currency box are rupees; Freshteam: experience in months', async () => {
    const doc = page(`<form id="jobApplicationForm">
      <label for="expectedSalary">Expected Salary <span>*</span></label><div class="input-group-custom"><div class="row"><div class="col-3"><input id="expectedSalary.currency" value="INR" readonly></div><div class="col"><input type="text" name="expectedSalary.amount" id="expectedSalary" required></div></div></div>
      <label for="currentSalary">Current Salary</label><div class="row input-group-custom"><div class="col-3"><select id="currentSalary.currency" aria-hidden="true" tabindex="-1"><option></option><option value="AFN">AFN</option><option value="INR">INR</option></select></div><div class="col"><input type="text" id="currentSalary"></div></div>
      <label for="exp">Total Experience (in months)*</label><input type="number" id="exp">
      <input type="file" id="avatar" name="email_photo">
    </form>`, 'https://signzy.keka.com/careers/applyjob/1');
    await executeAutofill(p, doc.location.href, doc, {});
    assert.equal(val(doc, '#expectedSalary'), '2600000');
    assert.equal(val(doc, '#currentSalary'), '1800000');
    assert.equal(val(doc, '#exp'), '54');
  });
  it('Zoho Recruit: the row label, not the salutation picklist\'s "-None-"', async () => {
    const doc = page(`<form><div class="crc-form-row"><label class="crm-from-label"><span>First Name</span><span>*</span></label><div class="crc-form-field"><crux-picklist-component><span>-None-</span></crux-picklist-component><input type="text" name="rec-form_1"></div></div>
      <div class="crc-form-row"><label class="crm-from-label"><span>Current Job Title.</span><span>*</span></label><div class="crc-form-field"><input type="text" name="rec-form_2"></div></div></form>`, 'https://skyroot.zohorecruit.in/jobs/Careers/1/x');
    await executeAutofill(p, doc.location.href, doc, {});
    assert.equal(val(doc, '[name="rec-form_1"]'), 'Arjun');
    assert.equal(val(doc, '[name="rec-form_2"]'), 'Senior Software Engineer');
  });
  it('SmartRecruiters: inputs inside open shadow roots, labelled by their host', async () => {
    const doc = page(`<form><spl-input id="h1" label="First name"></spl-input><spl-input id="h2" label="Confirm your email"></spl-input><spl-dropzone id="h3"></spl-dropzone></form>`, 'https://jobs.smartrecruiters.com/oneclick-ui/company/X/publication/1');
    for (const id of ['h1', 'h2']) doc.getElementById(id)!.attachShadow({ mode: 'open' }).innerHTML = `<div class="c-spl-form-field"><slot name="label"></slot><input id="false" type="text" class="c-spl-input"></div>`;
    doc.getElementById('h3')!.attachShadow({ mode: 'open' }).innerHTML = `<label for="f">Resume</label><input type="file" id="f">`;
    await executeAutofill(p, doc.location.href, doc, { resume: { name: 'cv.pdf', type: 'application/pdf', size: 4, data: Buffer.from('%PDF').toString('base64'), updatedAt: '' } });
    const inner = (id: string) => doc.getElementById(id)!.shadowRoot!.querySelector('input') as HTMLInputElement & { files: Array<{ name: string }> };
    assert.equal(inner('h1').value, 'Arjun');
    assert.equal(inner('h2').value, p.email);
    assert.equal(inner('h3').files[0]?.name, 'cv.pdf');
  });
  it('a combobox only picks from its own listbox, never another list left in the page', async () => {
    const doc = page(`<form><div class="field-wrapper"><label for="c">Please select the country where you currently reside.</label><input id="c" role="combobox"></div>
      <div id="phone-countries"><div role="option">Afghanistan+93</div><div role="option">India+91</div></div></form>`, 'https://job-boards.greenhouse.io/x/jobs/1');
    let clicked = false;
    doc.querySelectorAll('#phone-countries [role=option]').forEach((o) => o.addEventListener('click', () => (clicked = true)));
    await executeAutofill(p, doc.location.href, doc, {});
    assert.equal(clicked, false);
    assert.equal(val(doc, '#c'), '');
  });
  it('a date the form wants is not the notice period', () => {
    assert.equal(canonicalKey('*Earliest Start Date / 最短の入社可能日'), 'availableFrom');
    assert.equal(canonicalKey('Last Working Date*'), 'lastWorkingDay');
    assert.equal(canonicalKey('Experience in Years *'), 'totalYoe');
    assert.equal(canonicalKey('Source of Candidate *'), 'saved:source_how_heard');
  });
});

describe('Backend mapping adapter', () => {
  it('sends {label,type,options}, reads keys back by label; unknown/eeo are null, omitted labels unanswered', async () => {
    const { mapWithBackend } = await import('../src/lib/autofill/index');
    const g = globalThis as unknown as { chrome?: unknown };
    const prev = g.chrome;
    let sent: unknown = null;
    g.chrome = { runtime: { lastError: undefined, sendMessage: (msg: { fields: unknown }, cb: (r: unknown) => void) => {
      sent = msg.fields;
      cb({ ok: true, data: [{ label: 'Org you work for', key: 'currentCompany' }, { label: 'Pronouns', key: 'eeo' }, { label: 'Fav colour', key: 'unknown' }] });
    } } };
    try {
      const keys = await mapWithBackend([
        { label: 'Org you work for', kind: 'text' },
        { label: 'Pronouns', kind: 'select', options: ['she/her'] },
        { label: 'Fav colour', kind: 'text' },
        { label: 'Left out', kind: 'text' },
      ]);
      assert.deepEqual(sent, [{ label: 'Org you work for', type: 'text' }, { label: 'Pronouns', type: 'select', options: ['she/her'] }, { label: 'Fav colour', type: 'text' }, { label: 'Left out', type: 'text' }]);
      assert.deepEqual(keys, ['currentCompany', null, null, undefined]);
    } finally {
      g.chrome = prev;
    }
  });
});

describe('Generic forms', () => {
  it('a name="fullname" field gets the full name, not the last name ("ful-lname")', async () => {
    const doc = page('<form><label for="fn">Full name</label><input id="fn" name="fullname"><label for="em">Email</label><input id="em" name="email" type="email"></form>', 'https://careers.example.com/apply');
    await executeAutofill(p, doc.location.href, doc, {});
    assert.equal(val(doc, '#fn'), 'Arjun Rao');
  });
});
