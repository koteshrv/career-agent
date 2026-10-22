import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadDetailers, findDetailer, hostMatches } from '../../sources/detail/_registry.mjs';
import { run, runWithBrowserFallback } from '../../sources/fetch-detail.mjs';
import { htmlToTextFull } from '../../sources/detail/_text.mjs';

const mod = (id, extra = '') => `export default { id: '${id}', hosts: ['${id}.test'], matches: j => j.url.includes('${id}.test'), async fetch(j, ctx = {}) { ${extra || 'return { text: "hello " + j.url };'} } };`;

function tmpRegistry(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'detail-'));
  for (const [f, src] of Object.entries(files)) writeFileSync(path.join(dir, f), src);
  return loadDetailers(dir);
}

test('loads non-underscore modules, skips malformed/duplicate/underscore', async () => {
  const d = await tmpRegistry({
    'a.mjs': mod('a'), 'b.mjs': mod('b'), 'dup.mjs': mod('a'),
    '_helper.mjs': mod('h'), 'bad.mjs': 'export default { id: "bad" };', 'broken.mjs': 'throw new Error("x");',
  });
  assert.deepEqual([...d.keys()], ['a', 'b']);
  assert.deepEqual(d.get('a').hosts, ['a.test']);
});

test('real folder loads, ids are unique and every module declares hosts', async () => {
  const d = await loadDetailers();
  for (const id of ['lever', 'cars24', 'amazon', 'oraclecloud', 'greenhouse', 'peoplestrong',
    'accenture', 'ripplehire', 'bytedance', 'epam', 'google', 'infosys', 'tcs']) assert.ok(d.has(id), id);
  for (const x of d.values()) assert.ok(x.hosts.length > 0, `${x.id} hosts`);
});

test('findDetailer: first match wins; a throwing matcher is ignored', async () => {
  const d = await tmpRegistry({ 'a.mjs': 'export default { id:"a", matches(){ throw new Error("boom"); }, fetch(){} };', 'b.mjs': mod('b') });
  assert.equal(findDetailer(d, { url: 'https://b.test/x' }).id, 'b');
  assert.equal(findDetailer(d, { url: 'https://nope.example' }), null);
});

test('hostMatches matches suffixes on label boundaries', () => {
  assert.ok(hostMatches('https://jobs.lever.co/x', ['lever.co']));
  assert.ok(!hostMatches('https://evillever.co/x', ['lever.co']));
  assert.ok(!hostMatches('not a url', ['lever.co']));
});

test('career-site platform detailers route by tenant host or ats_provider, not by URL shape alone', async () => {
  const d = await loadDetailers();
  const route = job => findDetailer(d, job)?.id;
  assert.equal(route({ url: 'https://careers.hcltech.com/job/AI-Developer-II/135827-en_US' }), 'successfactors');
  assert.equal(route({ url: 'https://careers.allianz.com/global/en/job/100029/Customer-Care' }), 'phenom');
  assert.equal(route({ url: 'https://jobs.citi.com/job/belfast/dev/287/99108071456' }), 'radancy');
  assert.equal(route({ url: 'https://apply.careers.microsoft.com/careers/job/1970393556641091' }), 'eightfold');
  // An unlisted tenant is reached through the row's ats_provider (fetcher/jd_fetcher.py spawns on it too).
  assert.equal(route({ url: 'https://careers.acme.example/job/Pune-Dev/123456/' }), undefined);
  assert.equal(route({ url: 'https://careers.acme.example/job/Pune-Dev/123456/', ats_provider: 'successfactors' }), 'successfactors');
  assert.equal(route({ url: 'https://fractal.wd1.myworkdayjobs.com/Careers/job/AWS-Engineer_SR-16220' }), 'workday');
});

test('run: none / text / closed / cap / timeout', async () => {
  const d = await tmpRegistry({
    'a.mjs': mod('a'),
    'n.mjs': mod('n', 'return null;'),
    'c.mjs': mod('c', 'return { text: "", closed: true };'),
    'f.mjs': mod('f', 'return { text: "", final: true };'),
    'big.mjs': mod('big', 'return { text: "x".repeat(70000) };'),
    'slow.mjs': mod('slow', 'await new Promise(r => setTimeout(r, 500)); return { text: "late" };'),
  });
  assert.deepEqual(await run({ url: 'https://zzz.example' }, d, {}), { none: true });
  assert.deepEqual(await run({ url: 'https://a.test/1' }, d, {}), { text: 'hello https://a.test/1', closed: false, via: 'a' });
  assert.deepEqual(await run({ url: 'https://n.test/1' }, d, {}), { none: true });
  assert.deepEqual(await run({ url: 'https://c.test/1' }, d, {}), { text: '', closed: true, via: 'c' });
  assert.deepEqual(await run({ url: 'https://f.test/1' }, d, {}), { text: '', closed: false, via: 'f', final: true });
  assert.equal((await run({ url: 'https://big.test/1' }, d, {})).text.length, 60000);
  await assert.rejects(run({ url: 'https://slow.test/1' }, d, {}, 50), /timeout/);
});

test('htmlToTextFull: uncapped, keeps list/paragraph breaks, decodes escaped markup', () => {
  assert.equal(htmlToTextFull('<p>a</p><ul><li>b</li><li>c &amp; d</li></ul>'), 'a\n\n- b\n- c & d');
  assert.equal(htmlToTextFull('&lt;p&gt;x &amp;amp; y&lt;/p&gt;'), 'x & y');
  assert.equal(htmlToTextFull('<p>' + 'w '.repeat(5000) + '</p>').length, 9999);
});

test('runWithBrowserFallback: a WAF 403 is retried in a browser ctx, other errors are not', async () => {
  const d = await tmpRegistry({
    'f.mjs': mod('f', 'if (ctx.transport !== "browser") throw Object.assign(new Error("HTTP 403 Forbidden"), { status: 403 }); return { text: "jd via browser" };'),
    'g.mjs': mod('g', 'throw Object.assign(new Error("HTTP 500"), { status: 500 });'),
  });
  let closed = 0;
  const makeCtx = async url => {
    assert.match(url, /^https:\/\/f\.test\//);  // the posting page itself is loaded first
    return { ctx: { transport: 'browser' }, close: async () => { closed++; } };
  };
  assert.deepEqual(await runWithBrowserFallback({ url: 'https://f.test/1' }, d, makeCtx),
                   { text: 'jd via browser', closed: false, via: 'f' });
  assert.equal(closed, 1);  // the browser is always closed

  let built = 0;
  await assert.rejects(runWithBrowserFallback({ url: 'https://g.test/1' }, d, async () => { built++; return {}; }), /HTTP 500/);
  assert.equal(built, 0);   // no browser launched for a non-403
});
