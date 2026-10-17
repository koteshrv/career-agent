import test from 'node:test';
import assert from 'node:assert/strict';
import skima, { parseSkimaPage, resolveOrigin } from '../../sources/providers/skima.mjs';

const U1 = '809abdcd-71eb-4b6e-8441-d659ced660ba';
const U2 = 'bd53838b-0d0f-4834-9883-d4a841026cb7';
const card = (u, t, loc) => `<div class="flex"><div class="w-full"> <a href="/${u}" class="text-lg font-semibold text-primary"> ${t} </a> <p class="text-sm">Minimum 3 of experience</p> <div><span class="break-all text-sm"> ${loc} </span><div></div><span class="break-all text-sm"> In Office </span></div></div><a href="/${u}" class="inline-flex"><span>Apply</span></a></div>`;
const page = (cards, last = 1) => `<html><input id="skima-search-jobs-input">${cards}<div data-last-page="${last}" data-current-page="1" data-pagination-container></div></html>`;
const EMPTY = '<html><input id="skima-search-jobs-input"><p>Currently there are no job postings available.</p></html>';

function mockCtx(pages) {
  const calls = [];
  return { calls, sleep: async () => {}, fetchText: async (url, opts) => { calls.push({ url, opts }); const v = pages[calls.length - 1] ?? pages.at(-1); if (v instanceof Error) throw v; return v; } };
}

test('id, detect and origin guard', () => {
  assert.equal(skima.id, 'skima');
  assert.equal(skima.detect({ careers_url: 'https://techtable.skima.ai/' }).url, 'https://techtable.skima.ai/');
  for (const bad of [null, {}, { careers_url: 'https://careers.nykaa.com/' }, { careers_url: 'https://www.skima.ai/' }, { careers_url: 'http://a.skima.ai/' }, { careers_url: 'https://a.skima.ai:8443/' }, { careers_url: 'https://a.skima.ai.evil.example/' }, { careers_url: 'nope' }, { careers_url: 5 }]) {
    assert.equal(skima.detect(bad), null);
  }
  assert.equal(resolveOrigin({ careers_url: 'https://careers.nykaa.com/' }), 'https://careers.nykaa.com');
  for (const bad of ['https://127.0.0.1/', 'https://[::1]/', 'https://localhost/', 'https://u:p@x.example/', 'http://x.example/']) {
    assert.equal(resolveOrigin({ careers_url: bad }), null);
  }
});

test('parses cards, decodes entities, ignores Apply links', () => {
  const { jobs, lastPage } = parseSkimaPage(page(card(U1, 'R&amp;D Manager', 'Hyderabad') + card(U2, 'Data Engineer', 'India'), 3), 'Acme', 'https://a.skima.ai');
  assert.equal(lastPage, 3);
  assert.deepEqual(jobs, [
    { title: 'R&D Manager', url: `https://a.skima.ai/${U1}`, company: 'Acme', location: 'Hyderabad' },
    { title: 'Data Engineer', url: `https://a.skima.ai/${U2}`, company: 'Acme', location: 'India' },
  ]);
});

test('empty tenant is [], a foreign page throws', () => {
  assert.deepEqual(parseSkimaPage(EMPTY, 'Acme', 'https://a.skima.ai'), { jobs: [], lastPage: 1 });
  assert.throws(() => parseSkimaPage('<html>Access denied</html>', 'Acme', 'https://a.skima.ai'), /not a Skima/);
  assert.throws(() => parseSkimaPage(null, 'Acme', 'https://a.skima.ai'), /not a Skima/);
});

test('fetch walks pages with redirect:error; guard runs before any request', async () => {
  const ctx = mockCtx([page(card(U1, 'A', 'X'), 2), page(card(U2, 'B', 'Y'), 2)]);
  const jobs = await skima.fetch({ name: 'Acme', careers_url: 'https://careers.acme.com/' }, ctx);
  assert.deepEqual(jobs.map((j) => j.title), ['A', 'B']);
  assert.deepEqual(ctx.calls.map((c) => c.url), ['https://careers.acme.com/', 'https://careers.acme.com/?page=2']);
  assert.ok(ctx.calls.every((c) => c.opts.redirect === 'error'));
  const bad = mockCtx([EMPTY]);
  await assert.rejects(skima.fetch({ careers_url: 'http://x.skima.ai/' }, bad), /https Skima/);
  assert.equal(bad.calls.length, 0);
});

test('page ceilings: entry.max_pages and ctx.maxPages stop early; empty tenant is []', async () => {
  const more = page(card(U1, 'A', 'X'), 9);
  let ctx = mockCtx([more]);
  await skima.fetch({ careers_url: 'https://a.skima.ai/', max_pages: 2 }, ctx);
  assert.equal(ctx.calls.length, 2);
  ctx = mockCtx([more]);
  await skima.fetch({ careers_url: 'https://a.skima.ai/' }, { ...ctx, maxPages: 1 });
  assert.equal(ctx.calls.length, 1);
  assert.deepEqual(await skima.fetch({ careers_url: 'https://a.skima.ai/' }, mockCtx([EMPTY])), []);
});

test('a ctx.fetch rejection propagates unwrapped', async () => {
  const err = new Error('boom');
  await assert.rejects(skima.fetch({ careers_url: 'https://a.skima.ai/' }, { ...mockCtx([err]), maxPages: 1 }), (e) => e === err);
});
