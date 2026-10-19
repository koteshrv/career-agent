import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import nacl from '../../sources/node_modules/tweetnacl/nacl-fast.js'; // tests/ has no node_modules of its own
import talentrecruit, {
  resolveShortname, openBox, keyCandidates, decrypt, resetKeyCache, parseTalentRecruitPage, jobUrl,
} from '../../sources/providers/talentrecruit.mjs';
import detail, { parseJobUrl, rowText } from '../../sources/detail/talentrecruit.mjs';

const fixture = name => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const LIST = fixture('talentrecruit-list.json');            // a decrypted live page, trimmed
const REAL_BOX = fixture('talentrecruit-boxed-shortname.json'); // a live boxed response, as served

// The key the module ships (the career app bundle's `Kd`).
const PAGE_KEY = Uint8Array.from([98, 89, 42, 106, 113, 112, 94, 50, 73, 100, 114, 53, 108, 83, 52, 52, 87, 73, 89, 98, 75, 56, 121, 90, 57, 86, 68, 86, 94, 68, 85, 113]);
const b64 = u => Buffer.from(u).toString('base64');

/** Box `payload` for the holder of `recipientSecret`, the way the API answers. */
function seal(payload, recipientSecret = PAGE_KEY) {
  const server = nacl.box.keyPair();
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const recipientPublic = nacl.box.keyPair.fromSecretKey(recipientSecret).publicKey;
  const text = nacl.box(Buffer.from(JSON.stringify(payload)), nonce, recipientPublic, server.secretKey);
  return { text: b64(text), iv: b64(server.publicKey), key: b64(nonce) };
}

const row = (n, over = {}) => ({
  jobid: `U2FsdGVkX1${n}token=`, code: String(1000 + n), title: ` Analyst ${n} `,
  joblocation: 'Mumbai, Maharashtra, India', city: 'Mumbai', name: 'Advisory',
  publishedtime: '2026-10-17T10:07:25.000Z', createdtime: '2026-10-16T14:30:51.000Z',
  description: `<p>Role ${n} &amp; duties</p>`, qualificationcriteria: '<ul><li>CA</li></ul>', additionalinformation: null,
  ...over,
});
const page = (rows, count = rows.length) => ({ error: false, data: { data: { noOfTotalRecords: { count }, data: rows } } });
const rowsN = (from, n) => Array.from({ length: n }, (_, i) => row(from + i));

function mockCtx(replies, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      const next = (extra.texts || []).shift();
      if (next instanceof Error) throw next;
      return next;
    },
    ...extra,
  };
}

const ENTRY = { name: 'KPMG India', careers_url: 'https://kpmgindia.talentrecruit.com/career-page' };

test('id, detect and shortname parsing', () => {
  assert.equal(talentrecruit.id, 'talentrecruit');
  assert.equal(resolveShortname(ENTRY), 'kpmgindia');
  assert.equal(resolveShortname({ careers_url: 'https://appcareer.talentrecruit.com/career-page/?sortName=Voltas&departmentname=' }), 'voltas');
  assert.equal(resolveShortname({ careers_url: 'https://www.voltas.com/careers', talentrecruit: { shortname: 'voltas' } }), 'voltas');
  assert.match(talentrecruit.detect(ENTRY).url, /template\/job\/list\?limit=50&offset=0$/);
  for (const bad of [
    'http://kpmgindia.talentrecruit.com/career-page',            // not https
    'https://kpmgindia.talentrecruit.com.evil.example/',          // untrusted host
    'https://app.talentrecruit.com/', 'https://www.talentrecruit.com/', 'https://appcareer.talentrecruit.com/career-page',
    'https://www.voltas.com/careers',                             // branded host: explicit shortname only
    'not a url', null, undefined, 7,
  ]) assert.equal(talentrecruit.detect({ careers_url: bad }), null, String(bad));
  assert.equal(resolveShortname({ talentrecruit: { shortname: '../x' } }), null);
});

test('opens a real boxed response with the shipped key; a wrong key or a non-box is null', () => {
  const opened = openBox(REAL_BOX);
  assert.equal(opened.data.companyname, 'KPMG');
  assert.equal(openBox(REAL_BOX, nacl.randomBytes(32)), null);
  for (const junk of [null, {}, { text: 'x', iv: 'y', key: 'z' }, [], 'str']) assert.equal(openBox(junk), null);
});

test('keyCandidates finds 32-byte arrays in either bundle form', () => {
  const arr = [...PAGE_KEY].join(',');
  const js = `x;Kd=Ru.encodeBase64(new Uint8Array([${arr}]));b={secretKey:[${arr}]};c=[1,2,3];d=[${Array(32).fill(300).join(',')}]`;
  const ks = keyCandidates(js);
  assert.equal(ks.length, 2);
  assert.deepEqual([...ks[0]], [...PAGE_KEY]);
});

test('decrypt: a rotated key is re-read from the live bundle once, then cached', async () => {
  resetKeyCache();
  const rotated = nacl.randomBytes(32);
  const bundle = `var a=[${Array(32).fill(7).join(',')}];Kd=Ru.encodeBase64(new Uint8Array([${[...rotated].join(',')}]))`;
  const ctx = mockCtx([], { texts: ['<script src="runtime.1.js"></script><script src="main.abc123.js"></script>', bundle] });
  assert.deepEqual(await decrypt(seal({ ok: 1 }, rotated), ctx), { ok: 1 });
  assert.deepEqual(ctx.calls.map(c => c.url), ['https://appcareer.talentrecruit.com/', 'https://appcareer.talentrecruit.com/main.abc123.js']);
  assert.ok(ctx.calls.every(c => c.opts.redirect === 'error'));
  assert.deepEqual(await decrypt(seal({ ok: 2 }, rotated), ctx), { ok: 2 }); // cached: no new request
  assert.equal(ctx.calls.length, 2);
  resetKeyCache();
});

test('decrypt: no key opens it -> throws once the bundle is spent; a non-box throws naming its keys', async () => {
  resetKeyCache();
  const ctx = mockCtx([], { texts: ['<script src="main.abc.js"></script>', 'no keys here'] });
  await assert.rejects(decrypt(seal({ ok: 1 }, nacl.randomBytes(32)), ctx), /no key/);
  await assert.rejects(decrypt(seal({ ok: 1 }, nacl.randomBytes(32)), ctx), /no key/);
  assert.equal(ctx.calls.length, 2); // the bundle is read once per process
  await assert.rejects(decrypt({ statusCode: 400, message: 'bad' }, mockCtx([])), /statusCode, message/);
  resetKeyCache();
});

test('normalizes a live page: code URL, location, date, JD text', () => {
  const { jobs, total, rows } = parseTalentRecruitPage(LIST, 'KPMG India', 'kpmgindia');
  assert.equal(total, 3);
  assert.equal(rows, 3);
  assert.equal(jobs.length, 3);
  assert.deepEqual({ ...jobs[0], description: undefined }, {
    title: 'Assistant Manager - Data Science',
    url: 'https://kpmgindia.talentrecruit.com/career-page?jobcode=5445',
    company: 'KPMG India',
    location: 'Bangalore, Karnataka, India',
    postedAt: Date.parse('2026-10-17T10:07:25.000Z'),
    description: undefined,
  });
  assert.match(jobs[0].description, /^About KPMG in India/);
  assert.doesNotMatch(jobs[0].description, /<|&nbsp;/);
  assert.equal(new Set(jobs.map(j => j.url)).size, 3);
});

test('drops rows without a title or code; bad date and location degrade', () => {
  const { jobs } = parseTalentRecruitPage(page([
    row(1, { title: ' ' }), row(2, { code: null }), row(3, { code: 'x'.repeat(65) }), null,
    row(4, { publishedtime: 'soon', createdtime: null, joblocation: '', city: null }),
    row(5, { publishedtime: null }),
  ]), 'Acme', 'acme');
  assert.deepEqual(jobs.map(j => [j.title, j.location, j.postedAt]), [
    ['Analyst 4', '', undefined],
    ['Analyst 5', 'Mumbai, Maharashtra, India', Date.parse('2026-10-16T14:30:51.000Z')],
  ]);
  assert.equal(jobUrl('acme', 'A/1'), 'https://acme.talentrecruit.com/career-page?jobcode=A%2F1');
  assert.equal(jobUrl('acme', '\uD800'), null);
});

test('empty board is [], an API error throws', () => {
  for (const empty of [page([]), { error: false, data: {} }, { error: false, data: { data: { noOfTotalRecords: { count: 0 } } } }]) {
    assert.deepEqual(parseTalentRecruitPage(empty, 'A', 'a').jobs, []);
  }
  assert.throws(() => parseTalentRecruitPage({ error: true, message: 'Invalid queries' }, 'A', 'a'), /Invalid queries/);
  assert.throws(() => parseTalentRecruitPage(page('x'), 'A', 'a'), /array/);
});

test('fetch: sends the shortname header, redirect:error, walks row offsets to the total', async () => {
  const ctx = mockCtx([seal(page(rowsN(0, 50), 60)), seal(page(rowsN(50, 10), 60))]);
  const jobs = await talentrecruit.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 60);
  assert.equal(jobs.total_reported, 60);
  assert.deepEqual(ctx.calls.map(c => new URL(c.url).searchParams.get('offset')), ['0', '50']);
  assert.ok(ctx.calls.every(c => c.opts.redirect === 'error' && c.opts.headers.shortname === 'https://kpmgindia.talentrecruit.com'));
});

test('fetch: a server that ignores offset cannot loop; max_pages and ctx.maxPages bound the walk', async () => {
  const same = () => seal(page(rowsN(0, 50), 500));
  const looping = mockCtx([same(), same(), same()]);
  assert.equal((await talentrecruit.fetch(ENTRY, looping)).length, 50);
  assert.equal(looping.calls.length, 2);

  const orig = console.warn;
  const warnings = [];
  console.warn = m => warnings.push(m);
  try {
    const capped = mockCtx([seal(page(rowsN(0, 50), 500)), seal(page(rowsN(50, 50), 500)), same()]);
    assert.equal((await talentrecruit.fetch({ ...ENTRY, max_pages: 2 }, capped)).length, 100);
    assert.equal(capped.calls.length, 2);
    assert.match(warnings.at(-1), /raise max_pages/);
  } finally { console.warn = orig; }

  const probe = mockCtx([seal(page(rowsN(0, 50), 500)), same()], { maxPages: 1 });
  await talentrecruit.fetch(ENTRY, probe);
  assert.equal(probe.calls.length, 1);
});

test('fetch: first-page failure throws; a mid-walk failure keeps pages; no tenant throws before any request', async () => {
  const err = Object.assign(new Error('HTTP 403 Forbidden'), { status: 403 });
  await assert.rejects(talentrecruit.fetch(ENTRY, mockCtx([err])), /403/);

  const orig = console.warn;
  const warnings = [];
  console.warn = m => warnings.push(m);
  try {
    const broke = mockCtx([seal(page(rowsN(0, 50), 500)), err]);
    assert.equal((await talentrecruit.fetch(ENTRY, broke)).length, 50);
    assert.match(warnings[0], /stopped at page 2/);
    assert.equal(warnings.length, 1); // not the max_pages warning
  } finally { console.warn = orig; }

  const none = mockCtx([]);
  await assert.rejects(talentrecruit.fetch({ name: 'X', careers_url: 'https://evil.example/' }, none), /no tenant/);
  assert.equal(none.calls.length, 0);
});

test('detail: matches only code URLs; finds the row by code, closed once the list is spent', async () => {
  assert.deepEqual(parseJobUrl('https://kpmgindia.talentrecruit.com/career-page?jobcode=5445'), { shortname: 'kpmgindia', code: '5445' });
  for (const u of ['https://kpmgindia.talentrecruit.com/career-page', 'https://kpmgindia.talentrecruit.com/other?jobcode=1',
    'https://app.talentrecruit.com/career-page?jobcode=1', 'https://evil.example/career-page?jobcode=1']) assert.equal(detail.matches({ url: u }), false, u);

  const hitCtx = mockCtx([seal(page(rowsN(0, 100), 150)), seal(page(rowsN(100, 50), 150))]);
  const r = await detail.fetch({ url: 'https://acme.talentrecruit.com/career-page?jobcode=1120' }, hitCtx);
  assert.equal(r.closed, false);
  assert.equal(r.text, 'Analyst 120\n\nMumbai, Maharashtra, India | Advisory\n\nRole 120 & duties\n\n- CA');
  assert.equal(hitCtx.calls.length, 2);
  assert.equal(hitCtx.calls[0].opts.headers.shortname, 'https://acme.talentrecruit.com');

  const goneCtx = mockCtx([seal(page(rowsN(0, 3), 3))]);
  assert.deepEqual(await detail.fetch({ url: 'https://acme.talentrecruit.com/career-page?jobcode=999' }, goneCtx), { text: '', closed: true });
  assert.equal(rowText({ title: 'T' }), 'T');
});
