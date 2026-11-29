// The jd_rules interpreter (sources/detail/_rules.mjs): paths, embedded data, closed
// signals, placeholders, steps, and a broken rule failing loudly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileRule, fill, getPath, loadRules } from '../../sources/detail/_rules.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const rule = (extra = {}) => ({ id: 't', match: { url: ['^https://t\\.example/job/(?<id>\\d+)'], hosts: ['t.example'] }, steps: [{ url: 'https://api.t.example/{id}' }], extract: { text: { body: ['d'] } }, ...extra });
const ctx = reply => ({ calls: [], sleep: async () => {},
  fetchJson(u, o) { this.calls.push({ u, o }); if (reply instanceof Error) throw reply; return typeof reply === 'function' ? reply(u) : reply; },
  fetchText(u, o) { this.calls.push({ u, o }); return typeof reply === 'function' ? reply(u) : reply; } });

test('paths: dotted, numeric, wildcard, @-scoped; strings are not descended into', () => {
  const rec = { a: { b: [{ n: 'x' }, { n: 'y' }, {}] }, s: 'str' };
  assert.equal(getPath('a.b.1.n', rec), 'y');
  assert.deepEqual(getPath('a.b.*.n', rec), ['x', 'y']);
  assert.equal(getPath('s.0', rec), undefined);
  assert.equal(getPath('.', rec), rec);
  assert.equal(getPath('@job.title', rec, { job: { title: 'T' } }), 'T');
  assert.equal(getPath('@ld.name', rec, { src: { ld: { name: 'L' } } }), 'L');
});

test('placeholders: raw, |uri, unknown -> empty', () => {
  assert.equal(fill('https://x/{id}?q={q|uri}&e={nope}', { id: 'a/b', q: 'a b&c' }), 'https://x/a/b?q=a%20b%26c&e=');
});

test('match: named groups and query params become vars; decode/replace/encode; malformed escape is no match', () => {
  const c = compileRule(rule({
    match: { scheme: 'https', host: '^(?!www\\.)[a-z]+\\.t\\.example$', path: '^/job/(?<code>[^/]+)$', query: { ref: '^\\w+$' }, hosts: ['t.example'] },
    vars: { code: { from: 'code', decode: true, replace: [['/', '_']], encode: true }, finder: { template: 'Id="{code}",r={ref}' }, b64: { from: 'ref', base64: true } },
  }));
  const v = c.match({ url: 'https://acme.t.example/job/A%2FB%2F1?ref=x1' });
  assert.equal(v.code, 'A_B_1');
  assert.equal(c.match({ url: 'https://acme.t.example/job/1?ref=MTUxNTQ' }).b64, '15154');
  assert.equal(v.ref, 'x1');
  assert.equal(v.finder, 'Id="A_B_1",r=x1');
  assert.equal(v.origin, 'https://acme.t.example');
  assert.equal(c.match({ url: 'https://acme.t.example/job/%E0%A4%A?ref=x' }), null);
  assert.equal(c.match({ url: 'https://www.t.example/job/1?ref=x' }), null);
  assert.equal(c.match({ url: 'http://acme.t.example/job/1?ref=x' }), null);
  assert.equal(c.match({ url: 'https://acme.t.example/job/1' }), null);  // required query param missing
});

test('match gates: host_or_provider and provider_or_unclaimed_host', () => {
  const g = gate => compileRule(rule({ match: { url: ['/job/\\d+$'], hosts: ['t.example'], gate } }));
  const onHost = { url: 'https://t.example/job/1' }, offHost = { url: 'https://other.example/job/1' };
  assert.ok(g('url').match(offHost));
  assert.ok(!g('host').match(offHost));
  assert.ok(g('host_or_provider').match({ ...offHost, ats_provider: 't' }));
  assert.ok(!g('host_or_provider').match(offHost));
  const u = g('provider_or_unclaimed_host');
  assert.ok(u.match(onHost) && u.match({ ...onHost, ats_provider: 'generic' }));
  assert.ok(!u.match({ ...onHost, ats_provider: 'lever' }));
});

test('JSON paths into the record: title, facts, headed and bulleted sections, first non-empty, entries order', () => {
  const c = compileRule(rule({
    extract: {
      record: 'data',
      text: {
        title: 'name',
        head: [{ facts: [{ path: 'loc', format: 'Location: {}' }, { template: 'Exp: {min}-{max} yrs', when: 'not_null' }, { path: 'tags', join: ', ' }] }],
        body: [{ first: ['empty', 'desc'] }, { path: 'reqs', list: 'bullets', heading: 'Requirements' },
          { path: 'sections', entries: { order: ['b'], part: { path: 'text', heading_path: 'title' } } }],
      },
    },
  }));
  const r = c.parse({ data: { name: 'Dev', loc: 'Pune', min: 0, max: 3, tags: ['a', '', 'b'], empty: '<p></p>', desc: '<p>Build &amp; ship.</p>',
    reqs: ['<b>Go</b>', 'SQL'], sections: { a: { title: 'A', text: 'first' }, b: { title: 'B', text: 'second' } } } });
  assert.equal(r.text, 'Dev\n\nLocation: Pune | Exp: 0-3 yrs | a, b\n\nBuild & ship.\n\nRequirements\n- Go\n- SQL\n\nB\nsecond\n\nA\nfirst');
  assert.equal(r.closed, undefined);  // no closed_flag in the rule: no closed key
});

test('embedded data: JSON after a marker, regex+entities JSON, JSON-LD, containers, between markers', () => {
  const html = '<script>app.ddo = {"job":{"t":"T1","d":"<p>one</p>"}};</script>'
    + `<div data-props='{&#34;x&#34;: &#34;two&#34;}'></div>`
    + '<script type="application/ld+json">{"@type":"JobPosting","description":"<p>three</p>"}</script>'
    + '<section class="jd"><div>four</div><span class="btn">Apply</span></section>'
    + '<div id="body">five</div><div class="side">nav</div>';
  const c = compileRule(rule({
    extract: {
      sources: {
        ddo: { after: 'app.ddo = ', path: 'job' }, props: { regex: "data-props='([^']*)'", decode_entities: true, json: true },
        ld: { jsonld: true }, jd: { elements: 'class="jd"', drop: ['class="btn"'] }, main: { between: ['id="body"', '<div class="side"'] },
      },
      text: { title: '@ddo.t', body: ['@ddo.d', '@props.x', '@ld.description', '@jd.0', '@main'] },
    },
  }));
  assert.equal(c.parse(html).text, 'T1\n\none\n\ntwo\n\nthree\n\nfour\n\nfive');
});

test('closed signals: checks in order, closed_flag, closed_if_empty, error_unless; final', () => {
  const c = compileRule(rule({
    final: true,
    extract: {
      checks: [{ error_unless: { path: '@body.code', eq: 0 }, message: 't: code={@body.code}' }, { null_unless: { path: '.', type: 'object' } },
        { closed_if: { any: [{ path: 'id', ne_var: 'id' }, { path: 'state', re: ['^(closed|filled)$', 'i'] }] } }],
      record: 'job',
      closed_flag: { path: 'status', present: true, ne: 1 },
      text: { body: ['desc'] },
    },
  }));
  const p = (j, id = '7') => c.parse(j, { vars: { id } });
  assert.throws(() => p({ code: 5 }), /t: code=5/);
  assert.equal(p({ code: 0, job: null }), null);
  assert.deepEqual(p({ code: 0, job: { id: 8 } }), { text: '', closed: true });
  assert.deepEqual(p({ code: 0, job: { id: 7, state: 'Filled' } }), { text: '', closed: true });
  assert.deepEqual(p({ code: 0, job: { id: 7, desc: 'x', status: 1 } }), { text: 'x', final: true, closed: false });
  assert.deepEqual(p({ code: 0, job: { id: 7, desc: 'x', status: 0 } }), { text: 'x', final: true, closed: true });
  assert.deepEqual(p({ code: 0, job: { id: 7 } }), { text: '', final: true });  // no JD: final, not null
  const e = compileRule(rule({ extract: { sources: { page: { page_text: true } }, text: { body: ['@nothing'] },
    closed_if_empty: [{ path: '@page', re: ['no longer available', 'i'] }] } }));
  assert.deepEqual(e.parse('<p>This job is No longer available</p>'), { text: '', closed: true });
  assert.equal(e.parse('<p>Loading</p>'), null);
});

test('steps: query params drop empties, POST json body, save + require between steps, HTTP status -> closed', async () => {
  const c = compileRule(rule({
    steps: [
      { url: 'https://api.t.example/token', save: { tok: 'access_token' }, require: { tok: '.' } },
      { url: 'https://api.t.example/job', query: { id: '{id}', dom: '{dom}', hl: 'en' }, method: 'POST', headers: { authorization: 'Bearer {tok}' },
        body: { json: { jobId: '{id}', fixed: 'X' } }, redirect: 'error', timeout_ms: 5000, retries: 0 }],
    closed_status: [404],
    extract: { text: { title: 'name', body: ['desc'] } },
  }));
  const s = ctx(u => (u.endsWith('/token') ? { access_token: ' t1 ' } : { name: 'N', desc: 'D' }));
  const r = await c.run({ url: 'https://t.example/job/42' }, s, c.match({ url: 'https://t.example/job/42' }));
  assert.equal(r.text, 'N\n\nD');
  assert.equal(s.calls[1].u, 'https://api.t.example/job?id=42&hl=en');
  assert.equal(s.calls[1].o.method, 'POST');
  assert.equal(s.calls[1].o.headers.authorization, 'Bearer t1');
  assert.deepEqual(JSON.parse(s.calls[1].o.body), { jobId: '42', fixed: 'X' });
  assert.equal(s.calls[0].o.method, undefined);  // GET is never spelled out
  assert.equal(await c.run({}, ctx({ nope: 1 }), { id: '1' }), null);  // token missing: stop, no second request
  const gone = await c.run({}, ctx(Object.assign(new Error('HTTP 404'), { status: 404 })), { id: '1' });
  assert.deepEqual(gone, { text: '', closed: true });
  await assert.rejects(c.run({}, ctx(Object.assign(new Error('HTTP 500'), { status: 500 })), { id: '1' }), /500/);
});

test('compileRule fails loudly: bad regex, unknown source type, missing text, no hosts', () => {
  assert.throws(() => compileRule(rule({ match: { url: ['^(unclosed'], hosts: ['t.example'] } })), /jd_rules\/t\.json: match\.url\[0\]: bad regex/);
  assert.throws(() => compileRule(rule({ extract: { sources: { x: { css: '.jd' } }, text: { body: ['@x'] } } })), /source "x" has no known type/);
  assert.throws(() => compileRule(rule({ extract: {} })), /extract\.text is required/);
  assert.throws(() => compileRule(rule({ match: { url: ['x'], hosts: [] }, extract: { text: { body: ['a'] } } })), /match\.hosts is empty/);
  assert.throws(() => compileRule(rule({ extract: { checks: [{ closed_if: { path: 'a', re: '([' } }], text: { body: ['a'] } } })), /bad regex/);
});

test('every shipped rule compiles', () => {
  for (const r of loadRules().values()) assert.ok(compileRule(r).hosts.length, r.id);
});

test('a broken rule in SEEDER_CONFIG_DIR (hot-swap) fails --validate with exit 1; a good override is used', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jdcfg-'));
  mkdirSync(path.join(dir, 'jd_rules'));
  const cli = () => spawnSync('node', [path.join(ROOT, 'sources/fetch-detail.mjs'), '--validate'], { env: { ...process.env, SEEDER_CONFIG_DIR: dir }, encoding: 'utf8' });
  writeFileSync(path.join(dir, 'jd_rules', 'lever.json'), JSON.stringify({ id: 'lever', match: { url: ['^https://jobs\\.lever\\.co/(['], hosts: ['jobs.lever.co'] }, steps: [{ url: 'x' }], extract: { text: { body: ['a'] } } }));
  const bad = cli();
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /lever\.json: match\.url\[0\]: bad regex/);
  writeFileSync(path.join(dir, 'jd_rules', 'lever.json'), '{ not json');
  assert.equal(cli().status, 1);
  writeFileSync(path.join(dir, 'jd_rules', 'zz-new.json'), JSON.stringify({ id: 'zz-new', match: { url: ['^https://zz\\.example/j/(?<id>\\d+)'], hosts: ['zz.example'] }, steps: [{ url: 'https://zz.example/api/{id}' }], extract: { text: { body: ['d'] } } }));
  writeFileSync(path.join(dir, 'jd_rules', 'lever.json'), JSON.stringify(loadRules().get('lever')));
  const ok = cli();
  assert.equal(ok.status, 0, ok.stdout);
  assert.deepEqual(JSON.parse(ok.stdout), { ok: true, rules: loadRules().size + 1 });  // the new site is a rule file only
  const list = JSON.parse(spawnSync('node', [path.join(ROOT, 'sources/fetch-detail.mjs'), '--list'], { env: { ...process.env, SEEDER_CONFIG_DIR: dir }, encoding: 'utf8' }).stdout);
  assert.deepEqual(list.find(d => d.id === 'zz-new').hosts, ['zz.example']);
});
