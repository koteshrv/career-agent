import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import type { CandidateProfile } from '../src/types';
import { workAuthAnswer, profileFieldValue, fillProfileFields, fillComboboxes } from '../src/lib/autofill/profile-fields';
import { autofillGreenhouse } from '../src/lib/autofill/greenhouse';
import { buildFillReport } from '../src/lib/autofill/report';
import { initSubmitWatch, isConfirmed } from '../src/lib/submit-watch';
import { sendFunnel, companySignal } from '../src/lib/telemetry';
import { saveSettings, getSettings, getProfile, importAll, DEFAULT_SETTINGS } from '../src/lib/storage';

const base: CandidateProfile = {
  firstName: 'Priya', lastName: 'Rao', email: 'priya@example.com', phone: '9000000000', location: 'Bengaluru, India',
  linkedinUrl: '', githubUrl: '', portfolioUrl: '', workAuthorization: '', requiresSponsorship: false,
  currentCtcLpa: '18', expectedCtcLpa: '25', noticeDays: '30', totalYoe: '4.5', currentCompany: 'Acme Labs',
};
const AUTH = 'Are you legally authorized to work in the United States?';
const SPONSOR = 'Will you now or in the future require visa sponsorship?';

function dom(html: string, url = 'https://job-boards.greenhouse.io/acme/jobs/1') {
  const d = new JSDOM(`<!doctype html><body>${html}</body>`, { url });
  Object.assign(globalThis, { HTMLInputElement: d.window.HTMLInputElement, HTMLTextAreaElement: d.window.HTMLTextAreaElement, HTMLSelectElement: d.window.HTMLSelectElement, HTMLElement: d.window.HTMLElement });
  return d;
}

describe('Work authorization', () => {
  it('answers nothing until the status is set (new profiles start unset)', async () => {
    assert.equal((await getProfile()).workAuthorization, '');
    assert.equal(workAuthAnswer(AUTH, base), null);
    assert.equal(workAuthAnswer(SPONSOR, base), null);
  });

  it('keeps authorization and sponsorship separate', () => {
    const needs = { ...base, workAuthorization: 'NEED_SPONSORSHIP' as const, requiresSponsorship: true };
    assert.equal(workAuthAnswer(AUTH, needs), null, 'needing sponsorship must not answer "authorized: No"');
    assert.deepEqual(workAuthAnswer(SPONSOR, needs), { field: 'Requires Sponsorship', yes: true });
    const citizen = { ...base, workAuthorization: 'US_CITIZEN' as const };
    assert.deepEqual(workAuthAnswer(AUTH, citizen), { field: 'Work Authorized', yes: true });
    assert.deepEqual(workAuthAnswer(SPONSOR, citizen), { field: 'Requires Sponsorship', yes: false });
    // One question asking both: "authorized ... without sponsorship?"
    assert.deepEqual(workAuthAnswer('Are you authorized to work in the US without sponsorship?', needs), { field: 'Work Authorized', yes: false });
    assert.equal(workAuthAnswer('Are you authorized to work in the US without sponsorship?', { ...base, workAuthorization: 'OTHER' }), null);
  });

  it('Greenhouse selects follow those rules', () => {
    const html = `<form id="application_form">
      <div class="field"><label>${AUTH}</label><select id="a"><option value="">--</option><option value="1">Yes</option><option value="0">No</option></select></div>
      <div class="field"><label>${SPONSOR}</label><select id="s"><option value="">--</option><option value="1">Yes</option><option value="0">No</option></select></div>
    </form>`;
    let d = dom(html);
    autofillGreenhouse(base, d.window.document);
    assert.equal((d.window.document.getElementById('a') as HTMLSelectElement).value, '');
    assert.equal((d.window.document.getElementById('s') as HTMLSelectElement).value, '');
    d = dom(html);
    autofillGreenhouse({ ...base, workAuthorization: 'NEED_SPONSORSHIP', requiresSponsorship: true }, d.window.document);
    assert.equal((d.window.document.getElementById('a') as HTMLSelectElement).value, '', 'authorization left for the user');
    assert.equal((d.window.document.getElementById('s') as HTMLSelectElement).value, '1');
  });
});

describe('India fields', () => {
  it('maps labels to the profile, in the unit the field asks for', () => {
    const v = (label: string, numeric = false, p = base) => profileFieldValue(label, p, numeric)?.value ?? null;
    assert.equal(v('Current CTC (in LPA)*'), '18');
    assert.equal(v('Current CTC (INR per annum)'), '1800000');
    assert.equal(v('Current salary'), '18 LPA');
    assert.equal(v('Current CTC', true), '18');
    assert.equal(v('Expected CTC'), '25 LPA');
    assert.equal(v('What is your salary expectation (in lakhs)?'), '25');
    assert.equal(v('Notice period (in days)'), '30');
    assert.equal(v('Notice period in months'), '1');
    assert.equal(v('Notice Period'), '30 days');
    assert.equal(v('Total experience (in years)'), '4.5');
    assert.equal(v('Years of experience'), '4.5');
    assert.equal(v('How many years of experience do you have with Python?'), null);
    assert.equal(v('Years of experience in Java'), null);
    assert.equal(v('Current Company'), 'Acme Labs');
    assert.equal(v('Current employer'), 'Acme Labs');
    assert.equal(v('Why do you want to work here?'), null);
    assert.equal(v('Expected CTC', false, { ...base, expectedCtcLpa: '' }), null);
  });

  it('fills empty matching inputs and leaves the rest', () => {
    const d = dom(`<form>
      <label for="c">Current CTC (LPA)</label><input id="c" type="text">
      <label for="e">Expected CTC</label><input id="e" type="number">
      <label for="n">Notice period (days)</label><input id="n">
      <label for="x">Total Experience</label><input id="x" value="7">
      <label for="o">Current company</label><input id="o">
    </form>`);
    const doc = d.window.document;
    const out = fillProfileFields(doc, base);
    const val = (id: string) => (doc.getElementById(id) as HTMLInputElement).value;
    assert.deepEqual([val('c'), val('e'), val('n'), val('x'), val('o')], ['18', '25', '30', '7', 'Acme Labs']);
    assert.deepEqual(Object.keys(out).sort(), ['Current CTC', 'Current company', 'Expected CTC', 'Notice period']);
  });
});

/** A react-select lookalike: typing renders matching options; clicking one shows it as the single value. */
function reactSelect(doc: Document, id: string, label: string, options: string[]) {
  const wrap = doc.createElement('div');
  wrap.className = 'select-shell';
  wrap.innerHTML = `<label for="${id}">${label}</label><div class="select__control"><div class="select__value-container"><input id="${id}" role="combobox" aria-required="true" class="select__input"></div></div>`;
  doc.querySelector('form')!.appendChild(wrap);
  const input = wrap.querySelector('input')!;
  input.addEventListener('input', () => {
    wrap.querySelector('[role=listbox]')?.remove();
    if (!input.value) return;
    const list = doc.createElement('div');
    list.id = `${id}-listbox`;
    list.setAttribute('role', 'listbox');
    for (const o of options.filter((o) => o.toLowerCase().includes(input.value.toLowerCase()))) {
      const el = doc.createElement('div');
      el.setAttribute('role', 'option');
      el.textContent = o;
      el.addEventListener('click', () => {
        const sv = doc.createElement('div');
        sv.className = 'select__single-value singleValue';
        sv.textContent = o;
        wrap.querySelector('.select__value-container')!.prepend(sv);
        list.remove();
        input.value = '';
      });
      list.appendChild(el);
    }
    input.setAttribute('aria-controls', list.id);
    setTimeout(() => wrap.appendChild(list), 10); // React renders the menu a tick later
  });
  return wrap;
}

describe('Greenhouse new job-boards UI', () => {
  it('picks the matching option in react-select comboboxes', async () => {
    const d = dom('<form id="application-form"></form>');
    const doc = d.window.document;
    reactSelect(doc, 'question_1', `${AUTH}*`, ['Yes', 'No']);
    reactSelect(doc, 'question_2', `${SPONSOR}*`, ['Yes', 'No']);
    reactSelect(doc, 'country', 'Country*', ['India', 'Indonesia', 'British Indian Ocean Territory']);
    const out = await fillComboboxes(doc, { ...base, workAuthorization: 'US_CITIZEN' });
    assert.deepEqual(out, { 'Work Authorized': 'Yes', 'Requires Sponsorship': 'No', Country: 'India' });
    const shown = [...doc.querySelectorAll('.singleValue')].map((e) => e.textContent);
    assert.deepEqual(shown.sort(), ['India', 'No', 'Yes']);
    assert.deepEqual(buildFillReport(doc).empty, [], 'picked comboboxes are not "required and empty"');
  });

  it('leaves work-auth comboboxes alone while the status is unset, and flags them', async () => {
    const d = dom('<form id="application-form"></form>');
    const doc = d.window.document;
    reactSelect(doc, 'question_1', `${AUTH}*`, ['Yes', 'No']);
    assert.deepEqual(await fillComboboxes(doc, base), {});
    assert.deepEqual(buildFillReport(doc).empty, [`${AUTH}*`]);
  });

  it('flags a required resume upload hidden behind an Attach button', () => {
    const d = dom(`<form id="application-form">
      <div role="group" aria-labelledby="upload-label-resume" aria-required="true" class="file-upload">
        <div id="upload-label-resume" class="label upload-label">Resume/CV<span class="required">*</span></div>
        <button type="button">Attach</button><label class="visually-hidden" for="resume">Attach</label>
        <input id="resume" class="visually-hidden" type="file" accept=".pdf">
      </div>
      <div role="group" aria-labelledby="upload-label-cover" class="file-upload">
        <div id="upload-label-cover">Cover Letter</div><input id="cover_letter" type="file">
      </div>
    </form>`);
    assert.deepEqual(buildFillReport(d.window.document).empty, ['Resume/CV*']);
  });
});

describe('Submit watcher', () => {
  const job = { title: 'SDE 2', company: 'Acme', location: 'Bengaluru', url: 'https://jobs.lever.co/acme/1', atsType: 'lever' as const };
  const form = `<form id="f"><input type="email"><textarea></textarea><button type="submit" id="go">Submit application</button></form>`;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('needs a confirmation page, not just a click', () => {
    const p = { job, at: Date.now(), url: 'https://x/apply', textBefore: false };
    assert.equal(isConfirmed(p, 'https://x/apply', 'Please fix the errors below'), false);
    assert.equal(isConfirmed(p, 'https://x/apply/thanks', ''), true);
    assert.equal(isConfirmed(p, 'https://x/apply', 'Thank you for applying!'), true);
    // A job page that already said it before the submit proves nothing.
    assert.equal(isConfirmed({ ...p, textBefore: true }, 'https://x/apply', 'Thank you for applying!'), false);
    assert.equal(isConfirmed(p, 'https://x/other-job', ''), false);
  });

  it('ignores the job page Apply button and failed submits; fires once on confirmation', async () => {
    const d = dom(`<a role="button" id="apply">Apply</a><button id="apply2">Apply now</button>${form}`, job.url);
    const doc = d.window.document;
    const seen: string[] = [];
    initSubmitWatch(() => job, (j) => seen.push(j.title), d.window as unknown as Window);
    (doc.getElementById('apply') as HTMLElement).click();
    (doc.getElementById('apply2') as HTMLElement).click();
    assert.equal(d.window.sessionStorage.getItem('careeragent_pending_submit'), null, 'Apply outside a form never arms');
    (doc.getElementById('go') as HTMLElement).click(); // jsdom also fires submit
    assert.ok(d.window.sessionStorage.getItem('careeragent_pending_submit'));
    await wait(1200);
    assert.deepEqual(seen, [], 'validation errors, no confirmation: not applied');
    doc.body.insertAdjacentHTML('beforeend', '<h2>Thank you for applying to Acme!</h2>');
    await wait(1200);
    assert.deepEqual(seen, ['SDE 2']);
    await wait(1100);
    assert.deepEqual(seen, ['SDE 2'], 'only once');
    d.window.close();
  });

  it('recognises the thank-you page after a full-page POST redirect', async () => {
    const d = dom('<h1>Application received</h1>', `${job.url}/thanks`);
    d.window.sessionStorage.setItem('careeragent_pending_submit', JSON.stringify({ job, at: Date.now(), url: job.url, textBefore: false }));
    const seen: string[] = [];
    initSubmitWatch(() => null, (j) => seen.push(j.company), d.window as unknown as Window);
    assert.deepEqual(seen, ['Acme']);
    d.window.close();
  });

  it('forgets a stale submission', () => {
    const d = dom('<h1>Thanks for applying</h1>', `${job.url}/thanks`);
    d.window.sessionStorage.setItem('careeragent_pending_submit', JSON.stringify({ job, at: Date.now() - 120_000, url: job.url, textBefore: false }));
    const seen: string[] = [];
    initSubmitWatch(() => null, (j) => seen.push(j.company), d.window as unknown as Window);
    assert.deepEqual(seen, []);
    d.window.close();
  });
});

describe('Telemetry is on by default, with a switch', () => {
  it('sends URL + status by default and nothing once switched off, which an import cannot undo', async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: init?.body as string | undefined });
      return new Response(JSON.stringify({ intelligence: { company_slug: 'acme', total_applications: 9, interview_rate: 0.2, ghost_score: 0.4, median_response_days: 6 } }), { status: 200 });
    }) as typeof fetch;
    try {
      assert.equal(DEFAULT_SETTINGS.shareAnonymousStats, true);
      assert.equal(await sendFunnel(job(), 'SAVED'), true);
      assert.deepEqual(JSON.parse(calls[0].body!), { job_id: 'https://boards.greenhouse.io/acme/jobs/1', status: 'SAVED' });
      assert.ok((await companySignal('Acme Corp'))?.total_applications === 9);
      assert.equal(calls[1].url, 'https://api.careeragent.fyi/v1/intelligence/company/acme-corp');
      assert.ok(!calls.some((c) => /telemetry\/autofill/.test(c.url)), 'the autofill stats call is gone');

      // Switched off: nothing is sent, and an imported settings file (or the dashboard bridge) cannot switch it back on.
      await saveSettings({ ...(await getSettings()), shareAnonymousStats: false, statsNoticeSeen: true });
      calls.length = 0;
      await importAll({ format: 'careeragent-export', version: 1, exportedAt: '', settings: { ...DEFAULT_SETTINGS, shareAnonymousStats: true } } as never, 'merge');
      assert.equal((await getSettings()).shareAnonymousStats, false);
      assert.equal(await sendFunnel(job(), 'APPLIED'), false);
      assert.equal(await companySignal('Acme Corp'), null);
      assert.equal(calls.length, 0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
  it('an install from before the default change is on until it acknowledges the notice', async () => {
    await saveSettings({ ...DEFAULT_SETTINGS, shareAnonymousStats: false, statsNoticeSeen: undefined });
    const s = await getSettings();
    assert.equal(s.shareAnonymousStats, true);
    assert.equal(s.statsNoticeSeen, false);
  });
  const job = () => ({ title: 'T', company: 'Acme', location: '', url: 'https://boards.greenhouse.io/acme/jobs/1', atsType: 'greenhouse' as const, description: 'secret JD text' });
});
