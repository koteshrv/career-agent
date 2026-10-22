import test from 'node:test';
import assert from 'node:assert/strict';
import { htmlToTextFull } from '../../sources/detail/_text.mjs';
import { parseTcsPayload } from '../../sources/detail/tcs.mjs';

// TCS ships <p normal"=""> (a stray quote); it used to swallow the markup up to the next quote.
const BAD = '<p normal"="">TCS is hiring </p>\r\n<ul style="margin-top:0cm" type="disc">\r\n <li normal"=""><span lang="EN-US">Provide medical expertise</span> </li>\r\n</ul><p normal"="">Thanks</p>';

test('htmlToTextFull: a stray quote inside a tag does not swallow the body', () => {
  const t = htmlToTextFull(BAD);
  assert.match(t, /TCS is hiring/);
  assert.match(t, /- Provide medical expertise/);
  assert.match(t, /Thanks$/);
  assert.doesNotMatch(t, /[<>"]/);
});

test('htmlToTextFull: quoted attribute values (even with ">") are still stripped', () => {
  assert.equal(htmlToTextFull('<a title="a>b" href=\'x\'>link</a> text'), 'link text');
});

test('tcs payload with malformed attributes keeps the whole description', () => {
  const payload = { jobId: 1, title: 'Medical Reviewer PV', location: 'Bengaluru', description: BAD, applyby: '2099-01-01 00:00:00' };
  const r = parseTcsPayload({ payload }, '1', Date.parse('2026-10-23'));
  assert.match(r.text, /Provide medical expertise/);
  assert.match(r.text, /Thanks/);
});
