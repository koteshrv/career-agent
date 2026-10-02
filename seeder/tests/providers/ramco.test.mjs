import test from 'node:test';
import assert from 'node:assert/strict';
import ramco, { parseJobData, parseRamcoPage } from '../../sources/providers/ramco.mjs';

const obj = (path, over = {}) => {
  const f = { page_path: `"${path}"`, job_title: '`Account Executive - Exampleland`', job_code: '"Sales"', location: '"Exampleland"', job_status: '"Active"',
    location_coordinates: '`{lat=1.5, lon=2.5}`', experience: '`<p>3 to 5 Years</p>`', roles_responsibilities: '`<p>Sell &amp; grow.</p>\n<p>Second "line".</p>`',
    hr_spoc: '`Jane Roe`', priority: 'null', ...over };
  return `    {\n${Object.entries(f).map(([k, v]) => `      "${k}" : ${v}`).join(',\n')}\n    }`;
};
const html = (...objs) => `<html><script>\n  var other = [1];\n  const jobData = [\n    \n${objs.join(',\n    \n')}\n  ];\n  render(jobData);\n</script></html>`;
const mockCtx = (body, extra = {}) => { const calls = []; return { calls, sleep: async () => {}, fetchText: async (url, opts) => { calls.push({ url, opts }); if (body instanceof Error) throw body; return body; }, ...extra }; };

test('id and explicit-only detect', () => {
  assert.equal(ramco.id, 'ramco');
  assert.equal(ramco.detect({ provider: 'ramco' }).url, 'https://www.ramco.com/careers/jobs-by-locations');
  assert.equal(ramco.detect({ careers_url: 'https://www.ramco.com/careers' }), null);
});

test('tokenizer reads backtick, quoted and bare values, newlines and escapes', () => {
  const rows = parseJobData(html(obj('a-1'), obj('b-2', { job_title: '"Quote \\"x\\" \\u0041\\n"', priority: '3' })));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].roles_responsibilities, '<p>Sell &amp; grow.</p>\n<p>Second "line".</p>');
  assert.equal(rows[0].priority, null);
  assert.equal(rows[1].job_title, 'Quote "x" A\n');
  assert.equal(rows[1].priority, '3');
  assert.deepEqual(parseJobData('const jobData = [ ]'), []);
});

test('nothing is evaluated: a template substitution is rejected, not run', () => {
  globalThis.__ramcoPwned = false;
  assert.throws(() => parseJobData(html(obj('a', { job_title: '`${globalThis.__ramcoPwned = true}`' }))), /template substitution/);
  assert.equal(globalThis.__ramcoPwned, false);
  assert.throws(() => parseJobData('<html></html>'), /not found/);
  assert.throws(() => parseJobData('const jobData = [ { "a" : "unterminated'), /unterminated/);
  assert.throws(() => parseJobData('const jobData = [ foo ]'), /expected/);
});

test('normalizes jobs; skips inactive and malformed rows; never reads contact fields', () => {
  const jobs = parseRamcoPage(html(obj('sal-1'), obj('off', { job_status: '"Closed"' }), obj('', {}), obj('t', { job_title: '` `' }), obj('x y/z', { location: '"  "' })), 'Acme');
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], { title: 'Account Executive - Exampleland', url: 'https://www.ramco.com/careers/jobs-by-locations/sal-1', company: 'Acme', location: 'Exampleland', description: 'Sell & grow. Second "line".\n3 to 5 Years' });
  assert.equal(jobs[1].url, 'https://www.ramco.com/careers/jobs-by-locations/x%20y%2Fz');
  assert.equal(jobs[1].location, '');
  assert.ok(!JSON.stringify(jobs).includes('Jane Roe'));
});

test('fetch makes one request with redirect:error; transport errors propagate', async () => {
  const ctx = mockCtx(html(obj('a'), obj('a'), obj('b')));
  assert.equal((await ramco.fetch({ name: 'Acme' }, ctx)).length, 2);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  await assert.rejects(ramco.fetch({ name: 'Acme' }, mockCtx(boom, { sleep: async () => {} })), (e) => e === boom);
});
