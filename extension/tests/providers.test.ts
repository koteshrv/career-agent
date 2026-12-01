import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, complete, readText, redact, testProvider } from '../src/lib/providers';
import { autofillMap, answerForm, draftNote, parseJson, profileDigest } from '../src/lib/byok';
import { BRIDGE_URL, PROVIDERS, type ByokConfig } from '../src/lib/mode';
import { DEFAULT_PROFILE } from '../src/lib/storage';

const KEY = 'sk-test-SECRETKEY1234567890';
const gemini: ByokConfig = { kind: 'gemini', apiKey: 'AIzaSyFAKEKEYFAKEKEYFAKEKEY12345', model: 'gemini-flash-latest', baseUrl: '' };
const claude: ByokConfig = { kind: 'anthropic', apiKey: 'sk-ant-FAKEKEY123456789', model: 'claude-haiku-5-5', baseUrl: '' };
const openai: ByokConfig = { kind: 'openai_compat', apiKey: KEY, model: 'gpt-5-mini', baseUrl: '' };
const bridge: ByokConfig = { kind: 'openai_compat', apiKey: '', model: 'default', baseUrl: BRIDGE_URL };
const REQ = { system: 'Be brief.', messages: [{ role: 'user' as const, content: 'Hi' }], maxTokens: 100 };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const hdr = (r: RequestInit, k: string) => (r.headers as Record<string, string>)[k];
type Call = { url: string; init: RequestInit };
const stub = (reply: (c: Call) => Response | Promise<Response>) => {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => { const c = { url: String(url), init }; calls.push(c); return reply(c); }) as unknown as typeof fetch;
  return { calls, f };
};

describe('request builders', () => {
  it('gemini: generateContent with the key in x-goog-api-key, never in the URL', () => {
    const { url, init } = buildRequest(gemini, REQ);
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent');
    assert.ok(!url.includes(gemini.apiKey));
    assert.equal(hdr(init, 'x-goog-api-key'), gemini.apiKey);
    const b = JSON.parse(init.body as string);
    assert.equal(b.systemInstruction.parts[0].text, 'Be brief.');
    assert.deepEqual(b.contents, [{ role: 'user', parts: [{ text: 'Hi' }] }]);
    assert.equal(b.generationConfig.maxOutputTokens, 100);
    assert.equal(init.credentials, 'omit');
  });
  it('anthropic: /v1/messages with x-api-key, the version header and the direct-browser opt-in', () => {
    const { url, init } = buildRequest(claude, REQ);
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    assert.equal(hdr(init, 'x-api-key'), claude.apiKey);
    assert.equal(hdr(init, 'anthropic-version'), '2023-06-01');
    assert.equal(hdr(init, 'anthropic-dangerous-direct-browser-access'), 'true');
    assert.equal(hdr(init, 'Authorization'), undefined);
    const b = JSON.parse(init.body as string);
    assert.deepEqual([b.model, b.max_tokens, b.system, b.messages], ['claude-haiku-5-5', 100, 'Be brief.', REQ.messages]);
  });
  it('openai_compat: /chat/completions with a Bearer key; max_completion_tokens only on api.openai.com', () => {
    const o = buildRequest(openai, REQ);
    assert.equal(o.url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(hdr(o.init, 'Authorization'), `Bearer ${KEY}`);
    const ob = JSON.parse(o.init.body as string);
    assert.deepEqual(ob.messages[0], { role: 'system', content: 'Be brief.' });
    assert.equal(ob.max_completion_tokens, 100);
    assert.equal('max_tokens' in ob, false);
    const other = buildRequest({ ...openai, baseUrl: 'https://openrouter.ai/api/v1', model: 'x/y' }, REQ);
    assert.equal(other.url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(JSON.parse(other.init.body as string).max_tokens, 100);
  });
  it('the host CLI bridge (http://localhost:8765/v1) works with no key and sends no Authorization header', () => {
    const { url, init } = buildRequest(bridge, REQ);
    assert.equal(url, 'http://localhost:8765/v1/chat/completions');
    assert.equal(hdr(init, 'Authorization'), undefined);
    assert.equal(JSON.parse(init.body as string).max_tokens, 100);
  });
  it('every provider has a default base and model that build a valid URL', () => {
    for (const [kind, p] of Object.entries(PROVIDERS)) {
      const cfg: ByokConfig = { kind: kind as ByokConfig['kind'], apiKey: 'k'.repeat(12), model: p.model, baseUrl: '' };
      assert.doesNotThrow(() => new URL(buildRequest(cfg, REQ).url), kind);
    }
  });
});

describe('reading answers', () => {
  it('the first text of each provider\'s shape; garbage reads as empty', () => {
    assert.equal(readText('gemini', { candidates: [{ content: { parts: [{ text: 'a' }, { text: 'b' }] } }] }), 'ab');
    assert.equal(readText('anthropic', { content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'hi' }] }), 'hi');
    assert.equal(readText('openai_compat', { choices: [{ message: { content: 'yo' } }] }), 'yo');
    for (const k of ['gemini', 'anthropic', 'openai_compat'] as const) for (const bad of [null, {}, 'x', { choices: 3 }]) assert.equal(readText(k, bad), '');
  });
  it('parseJson tolerates fences and prose', () => {
    assert.deepEqual(parseJson('```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(parseJson('Sure! {"a":1} Done.'), { a: 1 });
    assert.equal(parseJson('nope'), null);
  });
});

describe('key handling', () => {
  it('a 401 says the key was rejected and never repeats it', async () => {
    const { f } = stub(() => json({ error: { message: `Incorrect API key provided: ${KEY}` } }, 401));
    await assert.rejects(complete(openai, REQ, f), (e: Error) => /rejected the key/.test(e.message) && !e.message.includes(KEY) && (e as { code?: string }).code === 'UNAUTHENTICATED');
  });
  it('quota, missing model, server errors and an empty answer each get a plain message', async () => {
    const cases: Array<[Response, RegExp]> = [[json({}, 429), /rate or quota/], [json({}, 404), /model "gpt-5-mini"/], [json({}, 500), /error 500/], [json({ choices: [{ message: { content: '' } }] }), /empty answer/]];
    for (const [res, re] of cases) await assert.rejects(complete(openai, REQ, stub(() => res.clone()).f), re);
  });
  it('an unreachable local server points at the address; a remote one at the connection', async () => {
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await assert.rejects(complete(bridge, REQ, down), /localhost:8765.*server running/);
    await assert.rejects(complete(openai, REQ, down), /api\.openai\.com.*connection/);
  });
  it('redact removes the key and key-shaped strings', () => {
    assert.equal(redact(`bad ${KEY} and AIzaSyFAKEKEYFAKEKEYFAKEKEY12345`, KEY), 'bad [key] and [key]');
  });
  it('testProvider reports ok or the message, and never throws', async () => {
    assert.equal((await testProvider(openai, stub(() => json({ choices: [{ message: { content: 'OK' } }] })).f)).ok, true);
    const bad = await testProvider(openai, stub(() => json({}, 401)).f);
    assert.equal(bad.ok, false);
  });
  it('the key goes only to the provider\'s own host, in a header', async () => {
    const { calls, f } = stub(() => json({ content: [{ type: 'text', text: 'OK' }] }));
    await complete(claude, REQ, f);
    assert.equal(calls.length, 1);
    assert.equal(new URL(calls[0].url).host, 'api.anthropic.com');
    assert.ok(!JSON.stringify(calls[0].init.body).includes(claude.apiKey));
    assert.ok(!calls[0].url.includes(claude.apiKey));
  });
});

describe('BYOK autofill and answers', () => {
  const reply = (text: string) => json({ choices: [{ message: { content: text } }] });
  it('maps labels to keys, drops unknown keys and labels it never saw', async () => {
    const { f, calls } = stub(() => reply('```json\n{"mappings":[{"label":"First name","key":"firstName","shape":"text"},{"label":"Gender","key":"eeo"},{"label":"Phone","key":"ssn"},{"label":"Invented","key":"email"}]}\n```'));
    const out = await autofillMap(openai, [{ label: 'First name', type: 'text' }, { label: 'Gender', type: 'select' }, { label: 'Phone', type: 'text' }], f);
    assert.deepEqual(out, [{ label: 'First name', key: 'firstName', shape: 'text' }, { label: 'Gender', key: 'eeo' }, { label: 'Phone', key: 'unknown' }]);
    const sent = JSON.parse(calls[0].init.body as string).messages.map((m: { content: string }) => m.content).join('\n');
    assert.match(sent, /<data>/);
    assert.ok(!sent.includes('@'), 'no profile values go out with a mapping request');
  });
  it('an unreadable answer is an error, not a silent empty fill', async () => {
    await assert.rejects(autofillMap(openai, [{ label: 'A', type: 'text' }], stub(() => reply('I cannot help')).f), /format autofill could not read/);
  });
  it('drafts answers only for questions asked, and shares no contact details or demographics', async () => {
    const profile = { ...DEFAULT_PROFILE, firstName: 'Asha', email: 'asha@example.com', phone: '+91 99999 11111', gender: 'Female', resumeText: 'Built payments APIs in Go.' } as typeof DEFAULT_PROFILE;
    const { f, calls } = stub(() => reply('{"answers":[{"n":1,"a":" Because payments. "},{"n":9,"a":"stray"},{"n":2,"a":""}]}'));
    const out = await answerForm(openai, [{ n: 1, q: 'Why us?' }, { n: 2, q: 'Anything else?' }], { title: 'SWE', company: 'Acme', excerpt: 'Go, payments' }, profile, f);
    assert.deepEqual(out, [{ n: 1, a: 'Because payments.' }]);
    const sent = calls[0].init.body as string;
    for (const secret of ['asha@example.com', '99999 11111', 'Female']) assert.ok(!sent.includes(secret), secret);
    assert.match(sent, /Built payments APIs in Go/);
    assert.ok(profileDigest(profile).length > 0);
  });
  it('drafts linkedin_note asking for at most 180 chars and caps the result at 200 chars', async () => {
    const profile = { ...DEFAULT_PROFILE, resumeText: 'Built payments APIs in Go.' };
    const longNote = 'Hi, I built Go payments APIs handling high throughput at Acme for four years. This Backend Engineer role matches my backend reliability work and experience closely. Excited to learn more about the team.';
    const { f, calls } = stub(() => reply(longNote));
    const out = await draftNote(openai, 'linkedin_note', { title: 'Backend Engineer', company: 'Acme', description: 'Go APIs' }, profile, 'warm', f);
    const sent = calls[0].init.body as string;
    assert.match(sent, /at most 180 characters/);
    assert.ok(out.length <= 200);
    assert.ok(out.endsWith('.'));
  });
});
