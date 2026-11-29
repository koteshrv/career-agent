import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';

import { autofillMap, answerForm, scorePage, aiStatus, queueJob, queueState, isConnected, disconnect, freshConnection, hostedResume, sendFieldReports } from '../src/lib/backend';
import { handleExternal } from '../src/lib/bridge';
import { getLabelKeys, getConnection, saveConnection, getSettings, saveSettings, exportAll, importAll, getApplications, DEFAULT_SETTINGS } from '../src/lib/storage';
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
const FIELDS = [{ label: 'First name', type: 'text' }, { label: 'Gender', type: 'select', options: ['Male', 'Female', 'Decline'] }];

describe('CareerAgent sign-in', () => {
  it('the dashboard hands the cae_ token over the bridge; ping reports when it runs out', async () => {
    assert.deepEqual(await aiStatus(), { connected: false, ai: false, mode: 'none' });
    assert.deepEqual(((await handleExternal({ action: 'ping' })) as { hosted: unknown }).hosted, { mode: 'none', expiresAt: null });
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

  it('a token stays out of settings and exports; sign out forgets it', async () => {
    await saveConnection(HOSTED);
    const bundle = await exportAll();
    assert.ok(!JSON.stringify(bundle).includes('cae_abc'), 'token never exported');
    assert.ok(!('aiApiKey' in bundle.settings));
    await disconnect();
    assert.deepEqual(await getConnection(), { mode: 'none', manual: true }, 'signed out in the extension: the dashboard does not reconnect it by itself');
  });

  it('an old self-hosted login in storage reads as signed out, and a dashboard token replaces it', async () => {
    await saveConnection({ mode: 'selfhost', baseUrl: 'http://localhost:8000', token: 'tok123' } as never);
    assert.deepEqual(await getConnection(), { mode: 'none' });
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'NOT_CONNECTED');
    assert.equal(calls.length, 0, 'nothing sent to the old address');
    assert.deepEqual(await handleExternal({ action: 'set_hosted_token', payload: { token: 'cae_abc', expiresAt: LATER } }), { saved: true });
    assert.equal(isConnected(await getConnection()), true);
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

    // Platform goes along; promoted rules from the API land in the local label cache (so no AI call next time).
    reply = () => json({ mappings: [], rules: [{ label: 'Total Experience (Yrs)', key: 'totalYoe' }, { label: 'x', key: 'bogus' }] });
    await autofillMap(FIELDS, 'lever');
    assert.equal(JSON.parse(calls[1].init.body as string).platform, 'lever');
    assert.deepEqual(await getLabelKeys(), { 'total experience yrs': 'totalYoe' });
    calls.pop();

    reply = () => json({ answers: [{ n: 1, a: 'Yes' }, { n: 'x', a: 'bad' }], credits: 0.25 });
    const job = { title: 'SDE', company: 'Acme', excerpt: 'Payments' };
    const questions = [{ n: 1, q: 'Azure experience?', options: ['Yes', 'No'] }];
    assert.deepEqual(await answerForm(questions, job), [{ n: 1, a: 'Yes' }]);
    assert.equal(calls[1].url, 'https://api.careeragent.fyi/v1/ai/answer-form');
    assert.deepEqual(JSON.parse(calls[1].init.body as string), { questions, job });
  });

  it('an expired hosted token: no request, asks to reconnect', async () => {
    await saveConnection({ ...HOSTED, expiresAt: '2020-01-01T00:00:00Z' });
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'UNAUTHENTICATED' && /reconnect/.test(e.message));
    assert.equal(calls.length, 0);
  });

  it('not connected: no request, a clear message', async () => {
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'NOT_CONNECTED' && /Sign in/.test(e.message));
    assert.equal(calls.length, 0);
    assert.deepEqual(await aiStatus(), { connected: false, ai: false, mode: 'none' });
  });

  it('429 ai_limit names the scope and when it resets; 503 ai_paused says AI is paused', async () => {
    await saveConnection(HOSTED);
    reply = () => json({ code: 'ai_limit', scope: 'day', error: 'limit', resets_at: '2026-10-19T00:00:00Z' }, 429);
    await assert.rejects(answerForm([{ n: 1, q: 'q' }], { title: 't', company: 'c', excerpt: '' }), (e: BridgeError) => e.code === 'AI_LIMIT' && /today's AI allowance/.test(e.message) && /resets/.test(e.message));
    reply = () => new Response(JSON.stringify({ code: 'ai_limit', scope: 'minute' }), { status: 429, headers: { 'Retry-After': '30' } });
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => /this minute.*resets/.test(e.message), 'Retry-After when there is no resets_at');
    reply = () => json({ code: 'ai_paused', error: 'paused' }, 503);
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'AI_PAUSED' && /paused/.test(e.message));
    assert.equal((await aiStatus()).ai, true, 'limits and pauses do not hide the buttons');
  });

  it('score-page: sends the posting, check omits cost, and a 404 does not switch autofill AI off', async () => {
    await saveConnection(HOSTED);
    const page = { url: 'https://x.test/j/1', title: 'SDE', company: 'Acme', description: 'd'.repeat(300) };
    reply = () => json({ found: true, cached: true, credits: 0, result: { score: 81, verdict: 'PASS', reason: 'r', matches: [], gaps: [] } });
    assert.equal((await scorePage(page, true)).result?.score, 81);
    assert.equal(calls[0].url, 'https://api.careeragent.fyi/v1/ai/score-page');
    assert.equal(JSON.parse(calls[0].init.body as string).check, true);
    reply = () => new Response('Not Found', { status: 404 });
    await assert.rejects(scorePage(page, false));
    assert.equal((await aiStatus()).ai, true, 'a missing score route leaves autofill AI on');
  });

  it('404 (an older API) hides AI until the next connect and stops calling', async () => {
    await saveConnection(HOSTED);
    reply = () => new Response('Not Found', { status: 404 });
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'AI_UNAVAILABLE');
    assert.deepEqual(await aiStatus(), { connected: true, ai: false, mode: 'hosted' });
    await assert.rejects(answerForm([{ n: 1, q: 'q' }], { title: 't', company: 'c', excerpt: '' }), (e: BridgeError) => e.code === 'AI_UNAVAILABLE');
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

  it('an unreachable API names the host', async () => {
    await saveConnection(HOSTED);
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    await assert.rejects(autofillMap(FIELDS), (e: BridgeError) => e.code === 'UNREACHABLE' && e.message.includes('api.careeragent.fyi'));
  });
});

describe('Queue button', () => {
  const job = { id: 'linkedin:4012345678', url: 'https://www.linkedin.com/jobs/view/4012345678/', title: 'Backend Engineer', company: 'Acme', page_title: 'Backend Engineer | Acme | LinkedIn', description: 'Build APIs' };

  it('reads the stable job id off LinkedIn and Naukri URLs', () => {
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

  it('saved to the pipeline, nothing sent, signed in or not', async () => {
    await saveConnection(HOSTED);
    assert.deepEqual(await queueJob(job), { saved: true });
    assert.equal(calls.length, 0);
    const saved = (await getApplications()).find((a) => a.url === job.url);
    assert.equal(saved?.status, 'SAVED');
    assert.equal(saved?.atsProvider, 'linkedin');
    assert.deepEqual(await queueState(job.url), { done: true });
  });
});

describe('Store manifest', () => {
  const cfg = readFileSync(new URL('../wxt.config.ts', import.meta.url), 'utf8');
  it('names no AI vendor host: AI goes through the CareerAgent API only', () => {
    for (const host of ['api.openai.com', 'api.anthropic.com', 'api.x.ai', 'googleapis.com']) assert.ok(!cfg.includes(host), host);
  });
  it('keeps the description under the store limit and the permissions to the listed set', () => {
    const d = /const DESCRIPTION = '([^']+)'/.exec(cfg)?.[1] ?? '';
    assert.ok(d.length > 0 && d.length <= 132, `${d.length} chars`);
    assert.match(cfg, /optional_host_permissions: \['http:\/\/localhost\/\*', 'http:\/\/127\.0\.0\.1\/\*', 'https:\/\/\*\/\*'\]/, 'local server and provider access is asked for when the user picks the mode');
    assert.ok(!/host_permissions:\s*\[[^\]]*<all_urls>/.test(cfg), 'no <all_urls> host permission');
    assert.match(cfg, /permissions: \['storage', 'activeTab', 'scripting', 'unlimitedStorage', 'sidePanel'\]/);
    assert.match(cfg, /connect-src \$\{connectSrc\(\)\.join\(' '\)\}/, 'extension pages talk to the hosts listed in src/lib/hosts.ts only');
  });
  it('no legacy self-host routes, and runtime permission requests only in the mode switcher and its helper', () => {
    const files = ['src', 'entrypoints'].flatMap((d) =>
      readdirSync(new URL(`../${d}`, import.meta.url), { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && /\.tsx?$/.test(f.name))
        .map((f) => `${f.parentPath}/${f.name}`)
    );
    assert.ok(files.length > 20, `${files.length} files`);
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const bad of ['/api/login', '/api/jobs/extension', '/api/ai/']) assert.ok(!src.includes(bad), `${f}: ${bad}`);
      if (src.includes('permissions.request') || src.includes('permissions?.request')) assert.match(f, /lib\/mode\.ts$/, `${f} asks for a permission`);
    }
  });
});

describe('staying signed in, resume and reports through the account', () => {
  const SOON = new Date(Date.now() + 86_400_000).toISOString();
  const NEXT = new Date(Date.now() + 7 * 86_400_000).toISOString();

  it('swaps a token that ends within two days for a fresh one; leaves a healthy or rejected one alone', async () => {
    await saveConnection({ mode: 'hosted', token: 'cae_old', expiresAt: LATER, email: 'p@x.io' });
    await freshConnection();
    assert.equal(calls.length, 0, 'seven days left: no request');
    await saveConnection({ mode: 'hosted', token: 'cae_old', expiresAt: SOON, email: 'p@x.io' });
    reply = () => json({ token: 'cae_new', expiresAt: NEXT, email: 'p@x.io' });
    const c = await freshConnection();
    assert.equal(calls[0].url, 'https://api.careeragent.fyi/v1/auth/extension-token/refresh');
    assert.equal(header(calls[0], 'Authorization'), 'Bearer cae_old');
    assert.deepEqual([c.token, c.expiresAt], ['cae_new', NEXT]);
    assert.equal((await getConnection()).token, 'cae_new');
    await saveConnection({ mode: 'hosted', token: 'cae_old', expiresAt: SOON });
    reply = () => json({ error: 'x' }, 401);
    assert.equal((await freshConnection()).token, 'cae_old', 'the dashboard reconnects it when it is next open');
  });

  it('fetches the primary PDF of the account when the extension has none', async () => {
    await saveConnection(HOSTED);
    reply = (url) =>
      url.endsWith('/v1/resumes') ? json({ resumes: [{ id: 'r1', filename: 'cv.docx', content_type: 'application/msword', size: 10, is_primary: true }, { id: 'r2', filename: 'Arjun.pdf', content_type: 'application/pdf', size: 4, is_primary: false }] })
      : url.endsWith('/file-token') ? json({ url: 'https://api.careeragent.fyi/v1/resumes/r2/file?token=t' })
      : new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    const r = await hostedResume();
    assert.deepEqual([r?.name, r?.type, r?.size, r?.data], ['Arjun.pdf', 'application/pdf', 4, Buffer.from('%PDF').toString('base64')]);
    await saveConnection({ mode: 'none' });
    assert.equal(await hostedResume(), null, 'signed out: nothing');
  });

  it('posts field reports with the bearer, and nothing when signed out', async () => {
    assert.deepEqual(await sendFieldReports([{ label: 'x' }]), { sent: 0 });
    assert.equal(calls.length, 0);
    await saveConnection(HOSTED);
    reply = () => json({ accepted: 1, dropped: 0 });
    assert.deepEqual(await sendFieldReports([{ label: 'x' }]), { sent: 1 });
    assert.equal(calls[0].url, 'https://api.careeragent.fyi/v1/extension/field-reports');
    assert.equal(header(calls[0], 'Authorization'), 'Bearer cae_abc');
  });
});
