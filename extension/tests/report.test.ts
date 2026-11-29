import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { setNativeValue } from '../src/lib/autofill/helpers';
import { buildFillReport, clearMarks, markFilled } from '../src/lib/autofill/report';

const html = `<form>
  <label for="fn">First name</label><input id="fn" required>
  <label for="em">Email</label><input id="em" type="email" required>
  <label for="cv">Resume</label><input id="cv" type="file" required>
  <label for="why">Why us?</label><textarea id="why" required></textarea>
  <label for="opt">Website</label><input id="opt">
</form>`;

test('the report lists what was set and which required fields are still empty', () => {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  Object.assign(globalThis, { HTMLInputElement: dom.window.HTMLInputElement, HTMLTextAreaElement: dom.window.HTMLTextAreaElement, HTMLSelectElement: dom.window.HTMLSelectElement, HTMLElement: dom.window.HTMLElement });
  setNativeValue(doc.getElementById('fn') as HTMLInputElement, 'Priya');
  const r = buildFillReport(doc);
  assert.deepEqual(r.filled, [{ label: 'First name', value: 'Priya' }]);
  assert.deepEqual(r.empty, ['Email', 'Resume', 'Why us?']);
  assert.ok(doc.getElementById('fn')!.hasAttribute('data-careeragent-filled'));
  assert.ok(doc.getElementById('em')!.hasAttribute('data-careeragent-attention'));
  clearMarks(doc);
  assert.equal(doc.querySelectorAll('[data-careeragent-filled], [data-careeragent-attention]').length, 0);
});

test('the report shows what the user sees: option text for selects, label text for radios and checkboxes', () => {
  const dom = new JSDOM(`<form>
    <label for="auth">Are you legally authorized to work in India?</label>
    <select id="auth"><option value="">Select...</option><option value="1">Yes</option><option value="0">No</option></select>
    <fieldset><legend>Willing to relocate?</legend>
      <label><input type="radio" name="reloc" value="1"> Yes</label><label><input type="radio" name="reloc" value="0"> No</label></fieldset>
    <input type="checkbox" id="terms" value="on"><label for="terms">I agree to the privacy notice</label>
    <div><span>Need sponsorship?</span><button type="button">Yes</button><button type="button">No</button></div>
  </form>`);
  const doc = dom.window.document;
  Object.assign(globalThis, { HTMLInputElement: dom.window.HTMLInputElement, HTMLTextAreaElement: dom.window.HTMLTextAreaElement, HTMLSelectElement: dom.window.HTMLSelectElement, HTMLElement: dom.window.HTMLElement });
  const sel = doc.getElementById('auth') as HTMLSelectElement;
  sel.value = '1';
  const no = doc.querySelectorAll<HTMLInputElement>('input[name="reloc"]')[1];
  no.checked = true;
  const terms = doc.getElementById('terms') as HTMLInputElement;
  terms.checked = true;
  const btn = doc.querySelectorAll('button')[1];
  for (const el of [sel, no, terms, btn]) markFilled(el);
  assert.deepEqual(buildFillReport(doc).filled.map((f) => f.value), ['Yes', 'No', 'I agree to the privacy notice', 'No']);
});
