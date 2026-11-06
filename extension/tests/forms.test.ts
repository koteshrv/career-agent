import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadForm, shown, PDF } from './forms.helper';
import { executeAutofill } from '../src/lib/autofill';
import { sanitizeProfile } from '../src/lib/sanitize';
import { workAuthAnswer } from '../src/lib/autofill/profile-fields';
import { cleanPath } from '../src/lib/autofill/fieldreport';
import { aiUnavailable } from '../src/lib/backend';

// What the dashboard sends over the bridge (web CandidateProfile), through the same sanitizer the extension uses.
const web = {
  firstName: 'Arjun', lastName: 'Rao', email: 'arjun@example.com', phone: '9845012345', location: 'Bengaluru, Karnataka, India',
  linkedinUrl: 'https://linkedin.com/in/arjun', workAuthorization: 'INDIAN_CITIZEN', requiresSponsorship: true,
  currentCtcFixedLpa: 18, currentCtcVariableLpa: 2, expectedCtcLpa: 26, noticePeriodDays: 60, totalExperienceYears: 4.5,
};
const profile = sanitizeProfile(web);
const GH = 'https://job-boards.greenhouse.io/seatgeek/jobs/4012345';
const noAI = async () => [];

describe('profile from the dashboard', () => {
  it('keeps Indian citizen / need-visa statuses and reads the dashboard\'s field names', () => {
    assert.equal(profile.workAuthorization, 'INDIAN_CITIZEN');
    assert.equal(profile.currentCtcLpa, '20');
    assert.equal(profile.noticeDays, '60');
    assert.equal(profile.totalYoe, '4.5');
    assert.equal(sanitizeProfile({ ...web, location: '', currentCity: 'Pune' }).location, 'Pune');
  });

  it('answers work authorization for the country asked, for Indian citizens', () => {
    const US = 'Are you authorized to work in the United States?';
    const SPONSOR = 'Will you now or in the future require visa sponsorship to work in the United States?';
    assert.deepEqual(workAuthAnswer(US, profile), { field: 'Work Authorized', yes: false });
    assert.deepEqual(workAuthAnswer(SPONSOR, profile), { field: 'Requires Sponsorship', yes: true });
    assert.deepEqual(workAuthAnswer('Are you legally authorized to work in India?', profile), { field: 'Work Authorized', yes: true });
    assert.deepEqual(workAuthAnswer('Are you authorized to work in India without sponsorship?', profile), { field: 'Work Authorized', yes: true });
    // No country in the question: the job's country decides; neither known: left to the user.
    assert.equal(workAuthAnswer('Are you authorized to work?', profile), null);
    assert.deepEqual(workAuthAnswer('Do you require sponsorship?', profile, 'US'), { field: 'Requires Sponsorship', yes: true });
    // An Indian citizen who did not tick "I will need sponsorship" may hold a work visa: not guessed abroad.
    const holds = { ...profile, requiresSponsorship: false };
    assert.equal(workAuthAnswer(US, holds), null);
    assert.equal(workAuthAnswer(SPONSOR, holds), null);
  });
});

describe('Greenhouse (job-boards, SeatGeek-like)', () => {
  it('fills contact, city, work authorization, sponsorship and the resume; leaves the opinion and company-fact questions', async () => {
    const { doc } = loadForm('greenhouse-seatgeek.html', GH);
    const r = await executeAutofill(profile, GH, doc, { resume: PDF, mapLabels: noAI });
    const v = (id: string) => (doc.getElementById(id) as HTMLInputElement).value;
    assert.deepEqual([v('first_name'), v('last_name'), v('email'), v('phone'), v('question_6001')], ['Arjun', 'Rao', 'arjun@example.com', '9845012345', 'https://linkedin.com/in/arjun']);
    assert.equal(shown(doc, 'candidate-location'), 'Bengaluru, Karnataka, India');
    assert.equal(shown(doc, 'question_6002'), 'No', 'authorized to work in the US');
    assert.equal(shown(doc, 'question_6003'), 'Yes', 'needs sponsorship');
    assert.equal((doc.getElementById('resume') as HTMLInputElement).files?.length, 1);
    assert.equal(shown(doc, 'gender'), '', 'EEO is never filled');
    assert.deepEqual(r.report!.empty.map((l) => l.replace(/ \*$/, '')), ['Why are you interested in working at SeatGeek?', 'Is the following statement True or False? SeatGeek was founded in 2008']);
  });

  it('drafts the required free-text answer when AI is available, and never guesses the true/false question', async () => {
    const { doc } = loadForm('greenhouse-seatgeek.html', GH);
    const asked: string[] = [];
    const r = await executeAutofill(profile, GH, doc, {
      resume: PDF, mapLabels: noAI,
      form: async (qs) => {
        asked.push(...qs.map((x) => x.q));
        const w = qs.find((x) => /Why are you interested/.test(x.q))!;
        return [{ n: w.n, a: 'I like building ticketing systems.' }];
      },
    });
    assert.ok(asked.some((q) => q === 'Why are you interested in working at SeatGeek?'));
    assert.ok(!asked.some((q) => /True or False/i.test(q)), 'company trivia is never sent');
    assert.equal((doc.getElementById('question_6004') as HTMLTextAreaElement).value, 'I like building ticketing systems.');
    assert.match(r.message, /1 drafted by AI/);
    assert.equal(shown(doc, 'question_6005'), '');
  });

  it('a failing AI leaves the question empty and does not stop the rest', async () => {
    const { doc } = loadForm('greenhouse-seatgeek.html', GH);
    const r = await executeAutofill(profile, GH, doc, { resume: PDF, mapLabels: noAI, form: async () => { throw new Error('limit'); } });
    assert.equal((doc.getElementById('question_6004') as HTMLTextAreaElement).value, '');
    assert.ok(r.success);
  });

  it('reports what stayed empty, without a single value', async () => {
    const { doc } = loadForm('greenhouse-seatgeek.html', `${GH}?gh_src=abc#app`);
    const r = await executeAutofill(profile, `${GH}?gh_src=abc#app`, doc, { mapLabels: noAI }); // no resume available
    const reports = r.fieldReports!;
    const by = (label: string) => reports.find((x) => x.label.startsWith(label))!;
    assert.deepEqual(reports.map((x) => x.reason).sort(), ['needs_ai', 'no_match', 'no_profile_value']);
    assert.deepEqual(by('Resume/CV'), { ats: 'greenhouse', host: 'job-boards.greenhouse.io', path: '/seatgeek/jobs/:id', label: 'Resume/CV', canonical: 'resume', reason: 'no_profile_value', field: { type: 'file', tag: 'input', role: '', autocomplete: '', name: '', id: 'resume', required: true } });
    assert.equal(by('Why are you interested').reason, 'needs_ai');
    assert.equal(by('Is the following').reason, 'no_match');
    assert.deepEqual(by('Is the following').field.options, undefined, 'a react-select lists its options only when open');
    const wire = JSON.stringify(reports);
    for (const secret of ['Arjun', 'Rao', 'arjun@example.com', '9845012345', 'linkedin.com/in', 'gh_src', '4012345', 'Bengaluru']) assert.ok(!wire.includes(secret), `report leaks ${secret}`);
  });

  it('a resume that is there but does not attach is an upload_blocked report', async () => {
    const { doc } = loadForm('greenhouse-seatgeek.html', GH);
    (doc.getElementById('resume') as HTMLInputElement).setAttribute('disabled', '');
    const r = await executeAutofill(profile, GH, doc, { resume: PDF, mapLabels: noAI });
    assert.equal(r.fieldReports!.some((x) => x.reason === 'upload_blocked'), false, 'a disabled input is not asked');
    const { doc: d2 } = loadForm('greenhouse-seatgeek.html', GH);
    const r2 = await executeAutofill(profile, GH, d2, { resume: { name: 'x.pdf', type: 'application/pdf', size: 0, data: '', updatedAt: '' }, mapLabels: noAI });
    assert.equal(r2.fieldReports!.find((x) => x.canonical === 'resume')?.reason, 'upload_blocked');
  });
});

describe('Lever', () => {
  const URL_ = 'https://jobs.lever.co/acme/3f2b8c1e-1111-2222-3333-444455556666/apply';
  it('fills the radios for the job\'s country and leaves the essay', async () => {
    const { doc } = loadForm('lever-acme.html', URL_);
    const r = await executeAutofill(profile, URL_, doc, { resume: PDF, mapLabels: noAI });
    const val = (n: string) => (doc.querySelector(`[name="${n}"]`) as HTMLInputElement).value;
    assert.deepEqual([val('name'), val('email'), val('location'), val('urls[LinkedIn]')], ['Arjun Rao', 'arjun@example.com', 'Bengaluru, Karnataka, India', 'https://linkedin.com/in/arjun']);
    assert.equal((doc.querySelector('[name="cards[a1][field0]"]:checked') as HTMLInputElement | null)?.value, 'Yes', 'authorized to work in India');
    assert.equal((doc.querySelector('[name="resume"]') as HTMLInputElement).files?.length, 1);
    assert.deepEqual(r.fieldReports!.map((x) => [x.label, x.reason]), [['Why do you want to work at Acme?', 'needs_ai']]);
    assert.equal(r.fieldReports![0].path, '/acme/:id/apply');
  });
});

describe('Ashby', () => {
  const URL_ = 'https://jobs.ashbyhq.com/acme/3f2b8c1e-1111-2222-3333-444455556666/application';
  it('clicks the Yes/No buttons and attaches the resume to the hidden input', async () => {
    const { doc } = loadForm('ashby-acme.html', URL_);
    await executeAutofill(profile, URL_, doc, { resume: PDF, mapLabels: noAI });
    assert.equal((doc.getElementById('_systemfield_name') as HTMLInputElement).value, 'Arjun Rao');
    assert.equal((doc.getElementById('_systemfield_resume') as HTMLInputElement).files?.length, 1);
    const pressed = [...doc.querySelectorAll('button')].filter((b) => b.hasAttribute('data-careeragent-filled')).map((b) => b.textContent);
    assert.deepEqual(pressed, ['No'], 'not authorized in the US');
  });
});

describe('report hygiene and connection state', () => {
  it('generalises paths', () => {
    assert.equal(cleanPath('https://x.com/a/B/12345/apply?x=1#y'), '/a/b/:id/apply');
    assert.equal(cleanPath('https://x.com/'), '/');
  });
  it('the AI-missing flag expires, so a deploy that adds the route does not need a new sign-in', () => {
    const c = { mode: 'hosted' as const, token: 'cae_x', aiMissing: true, aiMissingAt: 1_000 };
    assert.equal(aiUnavailable(c, 1_000 + 60_000), true);
    assert.equal(aiUnavailable(c, 1_000 + 11 * 60_000), false);
  });
});
