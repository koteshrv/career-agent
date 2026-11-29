import { test } from 'node:test';
import assert from 'node:assert/strict';
import { personalDetails, profileResume, resumeText, TEMPLATES, templateInfo } from '../src/lib/tailoredResume.ts';
import { docxText, xmlText } from '../src/lib/docxText.ts';
import { DEFAULT_PROFILE } from '../src/types/profile.ts';

const profile = {
  ...DEFAULT_PROFILE, firstName: 'Asha', lastName: 'Rao', skills: ['Go'],
  experiences: [{ id: '1', company: 'Acme', role: 'Engineer', startDate: '2020', endDate: '', current: true, description: '- Built APIs\n- Ran on-call' }],
  keyAccomplishments: ['Won a hackathon'],
  noticePeriodDays: 30, currentCtcFixedLpa: 12, currentCtcVariableLpa: 3, currentCity: 'Pune',
};

test('profileResume keeps every part of the profile, accomplishments as a section', () => {
  const r = profileResume(profile);
  assert.deepEqual(r.experience[0], { company: 'Acme', title: 'Engineer', location: '', start: '2020', end: 'Present', bullets: ['Built APIs', 'Ran on-call'] });
  assert.deepEqual(r.sections, [{ title: 'Achievements', items: ['Won a hackathon'] }]);
  assert.match(resumeText({ ...r, details: ['Notice period: 30 days'] }), /Achievements\n- Won a hackathon[\s\S]*Personal details\nNotice period: 30 days/);
});

test('personalDetails: only what the profile states, CTC as fixed plus variable', () => {
  assert.deepEqual(personalDetails(profile).map((d) => d.line), ['Notice period: 30 days', 'Current CTC: 15 LPA', 'Current location: Pune']);
  assert.deepEqual(personalDetails({ ...DEFAULT_PROFILE }), []);
  assert.equal(personalDetails({ ...DEFAULT_PROFILE, noticePeriodDays: 0 })[0].line, 'Notice period: Immediate');
});

test('xmlText turns WordprocessingML paragraphs into lines', () => {
  assert.equal(xmlText('<w:p><w:r><w:t>Asha &amp; Rao</w:t></w:r></w:p><w:p><w:r><w:t>Go</w:t><w:tab/><w:t>Rust</w:t></w:r></w:p>'), 'Asha & Rao\nGo Rust');
});

/** A one-entry zip, deflated with the platform's CompressionStream: what Word writes, minus the other parts. */
async function zip(name: string, body: string): Promise<ArrayBuffer> {
  const data = new Uint8Array(await new Response(new Blob([body]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  const n = new TextEncoder().encode(name);
  const local = new Uint8Array(30 + n.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 8, true); lv.setUint32(18, data.length, true); lv.setUint16(26, n.length, true);
  local.set(n, 30);
  const central = new Uint8Array(46 + n.length);
  const cv = new DataView(central.buffer);
  cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(20, data.length, true); cv.setUint16(28, n.length, true); cv.setUint32(42, 0, true);
  central.set(n, 46);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(10, 1, true); ev.setUint32(12, central.length, true); ev.setUint32(16, local.length + data.length, true);
  return new Blob([local, data, central, end]).arrayBuffer();
}

test('docxText reads the body of a .docx', async () => {
  const docx = await zip('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>Asha Rao</w:t></w:r></w:p><w:p><w:r><w:t>Backend engineer</w:t></w:r></w:p></w:body></w:document>');
  assert.equal(await docxText(docx), 'Asha Rao\nBackend engineer');
  await assert.rejects(docxText(new TextEncoder().encode('not a zip at all, just some text that is long enough').buffer), /not a Word/);
});

test('templates: 12 unique ids, only sidebar flagged as less ATS-friendly', () => {
  assert.equal(new Set(TEMPLATES.map((t) => t.value)).size, 12);
  for (const id of ['awesome', 'moderncv', 'sidebar', 'elegant']) assert.ok(TEMPLATES.some((t) => t.value === id), id);
  assert.deepEqual(TEMPLATES.filter((t) => !t.ats).map((t) => t.value), ['sidebar']);
  assert.ok(TEMPLATES.every((t) => t.label && t.hint));
});

test('templateInfo finds a template and falls back to Classic for an unknown id', () => {
  assert.equal(templateInfo('moderncv').label, 'ModernCV');
  assert.equal(templateInfo('gone').value, 'classic');
  assert.equal(templateInfo(undefined).value, 'classic');
});
