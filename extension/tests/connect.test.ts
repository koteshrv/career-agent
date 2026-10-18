import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

import { aiUrl, autofillMap, draftAnswer, aiStatus, connectHosted, loginSelfHost, parseBackendUrl, queueJob, queueState, isConnected } from '../src/lib/backend';
import { handleExternal } from '../src/lib/bridge';
import { getConnection, saveConnection, getSettings, saveSettings, exportAll, importAll, getApplications, DEFAULT_SETTINGS } from '../src/lib/storage';
import { BridgeError } from '../src/lib/messages';
import { jobKey, readBoardJob } from '../src/lib/jobboards';

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
let reply: (url: string) => Response = () => new Response('{}');
const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const header = (c: Call, name: string) => (c.init.headers as Record<string, string> | undefined)?.[name];

beforeEach(async () => {
  calls = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return reply(String(url));
  }) as typeof fetch;
  await saveConnection({ mode: 'none' });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const LATER = new Date(Date.now() + 7 * 86_400_000).toISOString();
const HOSTED = { mode: 'hosted' as const, token: 'cae_abc', expiresAt: LATER };
const SELF = { mode: 'selfhost' as const, baseUrl: 'http://192.168.1.20:8000', username: 'admin', token: 'tok123' };
const FIELDS = [{ label: 'First name', type: 'text' }, { label: 'Gender', type: 'select', options: ['Male', 'Female', 'Decline'] }];

describe('Connect to', () => {
  it('validates the self-host address and names the one origin to request', () => {
    assert.deepEqual(parseBackendUrl(' http://localhost:8000/ '), { base: 'http://localhost:8000', insecure: false, permission: 'http://localhost/*' });
    assert.equal(parseBackendUrl('http://nas.lan:8000').insecure, true);
    assert.equal(parseBackendUrl('https://ca.example.com/app/').base, 'https://ca.example.com/app');
    assert.throws(() => parseBackendUrl('ftp://x'), /http/);
    assert.throws(() => parseBackendUrl('not a url'), /address/);
  });

  it('self-host login posts to /api/login and keeps the bearer token out of settings and exports', async () => {
    reply = () => json({ token: 'tok123' });
    const c = await loginSelfHost('http://192.168.1.20:8000/', 'admin', 'pw');
    assert.equal(calls[0].url, 'http://192.168.1.20:8000/api/login');
    assert.deepEqual(JSON.parse(calls[0].init.body as string), { username: 'admin', password: 'pw' });
    assert.deepEqual(c, SELF);
    assert.deepEqual(await getConnection(), SELF);
    const bundle = await exportAll();
    assert.ok(!JSON.stringify(bundle).includes('tok123'), 'token never exported');
    assert.ok(!('aiApiKey' in bundle.settings));
  });

  it('wrong password is a clear error and stores nothing', async () => {
    reply = () => json({ detail: 'Invalid username or password' }, 401);
    await assert.rejects(loginSelfHost('http://localhost:8000', 'admin', 'nope'), /Wrong username or password/);
    assert.equal((await getConnection()).mode, 'none');
  });

  it('hosted: the dashboard hands the cae_ token over the bridge; ping reports when it runs out', async () => {
    await connectHosted();
    assert.deepEqual(await aiStatus(), { connected: false, ai: false, mode: 'hosted' });
    assert.deepEqual(((await handleExternal({ action: 'ping' })) as { hosted: unknown }).hosted, { mode: 'hosted', expiresAt: null });
    await assert.rejects(handleExternal({ action: 'set_hosted_token', payload: { token: 'session-cookie', expiresAt: LATER } }), /cae_/);
    await assert.rejects(handleExternal({ action: 'set_hosted_token', payload: { token: 'cae_x', expiresAt: '2020-01-01T00:00:00Z' } }), /future/);
    assert.deepEqual(await handleExternal({ action: 'set_hosted_token', payload: { token: 'cae_abc', expiresAt: LATER, email: 'p@x.io' } }), { saved: true });
    assert.deepEqual(await getConnection(), { ...HOSTED, email: 'p@x.io' });
    assert.deepEqual(((await handleExternal({ action: 'ping' })) as { hosted: unknown }).hosted, { mode: 'hosted', expiresAt: LATER });
    assert.equal(isConnected({ ...HOSTED, expiresAt: '2020-01-01T00:00:00Z' }), false, 'an expired token is not connected');
    assert.deepEqual(await handleExternal({ action: 'clear_hosted_token' }), { cleared: true });
    assert.equal((await getConnection()).token, undefined);
    assert.equal(calls.length, 0, 'no network for the handoff');
  });

  it('a token from the dashboard never overrides a self-hosted choice', async () => {
    await saveConnection(SELF);
    assert.deepEqual(await handleExternal({ action: 'set_hosted_token', payload: { token: 'cae_abc', expiresAt: LATER } }), { saved: false });
    assert.deepEqual(await getConnection(), SELF);
  });

  it('settings carry no AI provider or key, even from an old store or an imported file', async () => {
    await saveSettings({ ...DEFAULT_SETTINGS, aiProvider: 'gemini', aiApiKey: 'AIzaSy-old', aiModel: 'm' } as never);
    const s = await getSettings();
    assert.ok(!('aiApiKey' in s) && !('aiProvider' in s) && !('aiModel' in s));
    await importAll({ format: 'careeragent-export', version: 1, exportedAt: '', settings: { ...DEFAULT_SETTINGS, aiApiKey: 'sk-file' } } as never, 'merge');
    assert.ok(!JSON.stringify(await getSettings()).includes('sk-file'));
  });
});

describe('ai-client routing', () => {
  it('hosted goes to api.careeragent.fyi/v1/ai/* with the cae_ bearer and no cookies', async () => {
    await saveConnection(HOSTED);
    reply = () => json({ mappings: [{ label: 'First name', key: 'firstName' }] });
    assert.deepEqual(await autofillMap(FIELDS), [{ label: 'First name', key: 'firstName' }]);
    assert.equal(calls[0].url, 'https://api.careeragent.fyi/v1/ai/autofill-map');
    assert.equal(calls[0].init.credentials, 'omit');
    assert.equal(header(calls[0], 'Authorization'), 'Bearer cae_abc');
    assert.deepEqual(JSON.parse(calls[0].init.body as string), { fields: FIELDS });

    reply = () => json({ answer: 'I built ledgers.', grounded: true, notes: '' });
    const job = { title: 'SDE', company: 'Acme', excerpt: 'Payments' };
    assert.deepEqual(await draftAnswer('Why us?', job), { answer: 'I built ledgers.', grounded: true, notes: '' });
    assert.equal(calls[1].url, 'https://api.careeragent.fyi/v1/ai/draft-answer');
    assert.deepEqual(JSON.parse(calls[1].init.body as string), { question: 'Why us?', job });
    await draftAnswer('Why us?', job, 400);
    assert.equal(JSON.parse(calls[2].init.body as string).max_words, 150, 'max_words clamped to 10-150');
  });

  it('an expired hosted token: no request, asks to reconnect', async () => {
    await saveConnection({ ...HOSTED, expiresAt: '2020-01-01T00:00:00Z' });
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'UNAUTHENTICATED' && /reconnect/.test(e.message));
    assert.equal(calls.length, 0);
  });

  it('self-host goes to <base>/api/ai/* with the bearer token and no cookies', async () => {
    await saveConnection(SELF);
    reply = () => json({ mappings: [] });
    await autofillMap(FIELDS);
    assert.equal(calls[0].url, 'http://192.168.1.20:8000/api/ai/autofill-map');
    assert.equal(header(calls[0], 'Authorization'), 'Bearer tok123');
    assert.equal(calls[0].init.credentials, 'omit');
    assert.equal(aiUrl(SELF, 'draft-answer'), 'http://192.168.1.20:8000/api/ai/draft-answer');
  });

  it('not connected: no request, a clear message', async () => {
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'NOT_CONNECTED' && /Connect/.test(e.message));
    assert.equal(calls.length, 0);
    assert.deepEqual(await aiStatus(), { connected: false, ai: false, mode: 'none' });
  });

  it('429 ai_limit names the scope and when it resets; 503 ai_paused says AI is paused', async () => {
    await saveConnection(HOSTED);
    reply = () => json({ code: 'ai_limit', scope: 'day', error: 'limit', resets_at: '2026-10-19T00:00:00Z' }, 429);
    await assert.rejects(draftAnswer('q', { title: 't', company: 'c', excerpt: '' }), (e: BridgeError) => e.code === 'AI_LIMIT' && /today's AI allowance/.test(e.message) && /resets/.test(e.message));
    reply = () => new Response(JSON.stringify({ code: 'ai_limit', scope: 'minute' }), { status: 429, headers: { 'Retry-After': '30' } });
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => /this minute.*resets/.test(e.message), 'Retry-After when there is no resets_at');
    reply = () => json({ code: 'ai_paused', error: 'paused' }, 503);
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'AI_PAUSED' && /paused/.test(e.message));
    assert.equal((await aiStatus()).ai, true, 'limits and pauses do not hide the buttons');
  });

  it('404 (an older API) hides AI until the next connect and stops calling', async () => {
    await saveConnection(HOSTED);
    reply = () => new Response('Not Found', { status: 404 });
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'AI_UNAVAILABLE');
    assert.deepEqual(await aiStatus(), { connected: true, ai: false, mode: 'hosted' });
    await assert.rejects(draftAnswer('q', { title: 't', company: 'c', excerpt: '' }), (e: BridgeError) => e.code === 'AI_UNAVAILABLE');
    assert.equal(calls.length, 1, 'no second request after the 404');
    await handleExternal({ action: 'set_hosted_token', payload: { token: 'cae_new', expiresAt: LATER } });
    assert.equal((await aiStatus()).ai, true, 'a new token clears it');
  });

  it('a 401 from the hosted API drops the token', async () => {
    await saveConnection(HOSTED);
    reply = () => json({ code: 'unauthenticated' }, 401);
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'UNAUTHENTICATED');
    assert.equal(isConnected(await getConnection()), false);
  });

  it('a 401 from a self-host drops the token and asks to log in again', async () => {
    await saveConnection(SELF);
    reply = () => json({ detail: 'Not authenticated' }, 401);
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'UNAUTHENTICATED' && /Log in again/.test(e.message));
    assert.equal((await getConnection()).token, undefined);
  });

  it('an unreachable backend names the address', async () => {
    await saveConnection(SELF);
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'UNREACHABLE' && e.message.includes('http://192.168.1.20:8000'));
  });
});

describe('Queue button', () => {
  const job = { id: 'linkedin:4012345678', url: 'https://www.linkedin.com/jobs/view/4012345678/', title: 'Backend Engineer', company: 'Acme', page_title: 'Backend Engineer | Acme | LinkedIn', description: 'Build APIs' };

  it('reads the stable job id like the self-host extension did', () => {
    assert.deepEqual(jobKey('https://www.linkedin.com/jobs/search/?currentJobId=4012345678&keywords=go'), { id: 'linkedin:4012345678', url: 'https://www.linkedin.com/jobs/view/4012345678/' });
    assert.equal(jobKey('https://www.linkedin.com/jobs/view/backend-engineer-at-acme-4012345678/')?.id, 'linkedin:4012345678');
    assert.equal(jobKey('https://www.linkedin.com/jobs/collections/recommended/'), null);
    assert.deepEqual(jobKey('https://www.naukri.com/job-listings-sde-acme-bengaluru-3-to-5-years-061025012345/'), { id: 'naukri:061025012345', url: 'https://www.naukri.com/job-listings-sde-acme-bengaluru-3-to-5-years-061025012345' });
    assert.equal(jobKey('https://evil.example/jobs/view/1/'), null);
  });

  it('reads title, company and the JD container text off the page', () => {
    const d = new JSDOM(`<title>Backend Engineer | Acme | LinkedIn</title><div class="job-details-jobs-unified-top-card__job-title"><h1>Backend Engineer</h1></div>
      <div class="job-details-jobs-unified-top-card__company-name"><a>Acme\nFollow</a></div><div id="job-details">Build APIs</div>`);
    assert.deepEqual(readBoardJob('https://www.linkedin.com/jobs/view/4012345678/', d.window.document), job);
    assert.equal(readBoardJob('https://www.linkedin.com/jobs/view/4012345678/', new JSDOM('<h1>x</h1>').window.document), null, 'no JD yet: nothing to send');
  });

  it('self-host: POSTs the posting to /api/jobs/extension/batch with the token', async () => {
    await saveConnection(SELF);
    reply = () => json({ status: 'success' }, 202);
    assert.deepEqual(await queueJob(job), { where: 'selfhost' });
    assert.equal(calls[0].url, 'http://192.168.1.20:8000/api/jobs/extension/batch');
    assert.equal(header(calls[0], 'Authorization'), 'Bearer tok123');
    const { id: _id, ...sent } = job;
    void _id;
    assert.deepEqual(JSON.parse(calls[0].init.body as string), { jobs: [sent] });
    assert.deepEqual(await queueState(job.url), { mode: 'selfhost', done: true });
  });

  it('hosted (or not connected): saved to the pipeline, nothing sent', async () => {
    await saveConnection(HOSTED);
    assert.deepEqual(await queueJob(job), { where: 'pipeline' });
    assert.equal(calls.length, 0);
    const saved = (await getApplications()).find((a) => a.url === job.url);
    assert.equal(saved?.status, 'SAVED');
    assert.equal(saved?.atsProvider, 'linkedin');
    assert.deepEqual(await queueState(job.url), { mode: 'hosted', done: true });
  });
});

describe('Store manifest', () => {
  const cfg = readFileSync(new URL('../wxt.config.ts', import.meta.url), 'utf8');
  it('names no AI vendor host anywhere', () => {
    for (const host of ['generativelanguage.googleapis.com', 'api.openai.com', 'api.anthropic.com', 'api.groq.com']) assert.ok(!cfg.includes(host), host);
  });
  it('keeps the description under the store limit and the custom backend optional', () => {
    const d = /const DESCRIPTION = '([^']+)'/.exec(cfg)?.[1] ?? '';
    assert.ok(d.length > 0 && d.length <= 132, `${d.length} chars`);
    assert.match(cfg, /optional_host_permissions: \['http:\/\/\*\/\*', 'https:\/\/\*\/\*'\]/);
    assert.ok(!/host_permissions: \[[^\]]*'<all_urls>'/.test(cfg));
  });
});
