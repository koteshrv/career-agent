import test from 'node:test';
import assert from 'node:assert/strict';
import klimb, { parseKlimbPage, resolveSlug } from '../../sources/providers/klimb.mjs';

const ID1 = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const ID2 = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const open = (n, id, title, loc) => `
  <div
    data-template-department="Engineering"
    data-template-role="Engineer" data-template-locaName="${loc}" id="idPos${n}"
    class="col-md-12 padd-off clearfix">
    <div class="cursor-point" onclick="redirectToPage('/acme/${id}?source=careers')">
    <li class="job-list-box"><div class="role-new role">${title}</div>
      <div class="info padd-off-new">${loc}</div>
      <div class="info apply-now" onclick="redirectToPage('/acme/${id}/apply?source=careers') ">Apply Now</div>
      <div class="current-opening-desc" onclick="redirectToPage('/acme/${id}?source=careers') ">A teaser</div>
    </li></div></div>`;
const html = `<html><body><input id="cusId" value="x">${open(1, ID1, 'Staff Engineer &amp; Lead', 'Noida')}${open(2, ID2, 'Designer', 'Pune &amp; Remote')}${open(3, ID1, 'Staff Engineer &amp; Lead', 'Noida')}</body></html>`;
const entry = { name: 'Acme', provider: 'klimb', careers_url: 'https://joblist.klimb.io/acme' };

test('id, detect and slug resolution', () => {
  assert.equal(klimb.id, 'klimb');
  assert.equal(klimb.detect(entry).url, 'https://joblist.klimb.io/acme');
  assert.equal(resolveSlug({ provider: 'klimb', klimb: { slug: 'exampleco' } }), 'exampleco');
  assert.equal(resolveSlug({ careers_url: 'https://jobs.klimb.io/acme/abc' }), 'acme');
  for (const bad of [null, {}, { careers_url: 'http://joblist.klimb.io/acme' }, { careers_url: 'https://evil.example/acme' }, { careers_url: 'https://joblist.klimb.io/' }, { careers_url: 'nope' }, { careers_url: 42 }]) {
    assert.equal(klimb.detect(bad), null);
  }
});

test('parses openings, decodes entities, dedupes by id', () => {
  assert.deepEqual(parseKlimbPage(html, 'Acme', 'acme'), [
    { title: 'Staff Engineer & Lead', url: `https://jobs.klimb.io/acme/${ID1}`, company: 'Acme', location: 'Noida' },
    { title: 'Designer', url: `https://jobs.klimb.io/acme/${ID2}`, company: 'Acme', location: 'Pune & Remote' },
  ]);
});

test('empty page is an empty board; an unrecognised page throws', () => {
  assert.deepEqual(parseKlimbPage('', 'Acme', 'acme'), []);
  assert.deepEqual(parseKlimbPage('<html><div class="job-list-box-none">No openings</div></html>', 'Acme', 'acme'), []);
  assert.throws(() => parseKlimbPage('<html><body>Something else</body></html>', 'Acme', 'acme'), /markup not found/);
});

test('fetch makes one redirect:error request to the list page', async () => {
  const calls = [];
  const ctx = { fetchText: async (url, opts) => { calls.push({ url, opts }); return html; } };
  assert.equal((await klimb.fetch(entry, ctx)).length, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://joblist.klimb.io/acme');
  assert.equal(calls[0].opts.redirect, 'error');
});

test('refuses to fetch without a resolvable slug', async () => {
  const calls = [];
  const ctx = { fetchText: async (u) => { calls.push(u); return ''; } };
  await assert.rejects(klimb.fetch({ name: 'Acme', careers_url: 'https://evil.example/x' }, ctx), /cannot derive/);
  assert.equal(calls.length, 0);
});
