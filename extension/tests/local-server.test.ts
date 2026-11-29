/** Local mode end to end: backend.ts against a real HTTP stub of the self-host server (tests/selfhost-stub.helper.ts). */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startStub, type Stub } from './selfhost-stub.helper';
import { autofillMap, answerForm, scorePage, aiUsage, accountResumes, hostedResume, sendFieldReports, aiStatus } from '../src/lib/backend';
import { handleExternal } from '../src/lib/bridge';
import { saveModeConfig, saveConnection, exportAll, getModeConfig } from '../src/lib/storage';
import { testLocal, testCloud } from '../src/lib/modetest';
import { sendFunnel } from '../src/lib/telemetry';
import { saveSettings, getSettings } from '../src/lib/storage';
import { DEFAULT_MODE_CONFIG } from '../src/lib/mode';

let stub: Stub;
const realFetch = globalThis.fetch;
const hosted: string[] = [];
before(async () => {
  stub = await startStub();
  // Anything that is not the stub is the hosted API: record it, answer 200, never touch the network.
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (new URL(String(url)).hostname === '127.0.0.1') return realFetch(url, init);
    hosted.push(String(url));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
});
after(async () => { globalThis.fetch = realFetch; await stub.close(); });
beforeEach(async () => {
  stub.calls.length = 0; hosted.length = 0; stub.aiConfigured = true;
  await saveConnection({ mode: 'hosted', token: 'cae_cloudtoken', expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  await saveModeConfig({ ...DEFAULT_MODE_CONFIG, mode: 'local', local: { baseUrl: stub.url, token: stub.token } });
});

describe('local mode against the self-host stub', () => {
  it('connection test reads GET /v1/selfhost/status with the cas_ bearer', async () => {
    const r = await testLocal({ baseUrl: stub.url, token: stub.token });
    assert.equal(r.ok, true);
    assert.match(r.message, /Connected to CareerAgent 1\.0\.0\. AI: gemini gemini-flash-latest\. 42 jobs indexed/);
    assert.deepEqual(stub.calls.map((c) => [c.method, c.path, c.auth]), [['GET', '/v1/selfhost/status', `Bearer ${stub.token}`]]);
  });
  it('a wrong token, an unconfigured AI and a dead address each read plainly', async () => {
    assert.match((await testLocal({ baseUrl: stub.url, token: 'cas_wrong' })).message, /did not accept this token/);
    stub.aiConfigured = false;
    assert.match((await testLocal({ baseUrl: stub.url, token: stub.token })).message, /AI not set up/);
    assert.match((await testLocal({ baseUrl: 'http://127.0.0.1:9', token: stub.token })).message, /Can't reach/);
    assert.match((await testLocal({ baseUrl: stub.url, token: '' })).message, /Paste the token/);
  });
  it('autofill and drafts go to the local server with the local token, not the cloud one', async () => {
    const m = await autofillMap([{ label: 'First name', type: 'text' }, { label: 'Pet', type: 'text' }]);
    assert.deepEqual(m.map((x) => x.key), ['firstName', 'unknown']);
    const a = await answerForm([{ n: 1, q: 'Why us?' }], { title: 'SWE', company: 'Acme', excerpt: 'x' });
    assert.deepEqual(a, [{ n: 1, a: 'from the local server' }]);
    assert.deepEqual(stub.calls.map((c) => [c.path, c.auth]), [['/v1/ai/autofill-map', `Bearer ${stub.token}`], ['/v1/ai/answer-form', `Bearer ${stub.token}`]]);
    assert.deepEqual(hosted, [], 'nothing reached the hosted API');
  });
  it('works with no CareerAgent sign-in at all', async () => {
    await saveConnection({ mode: 'none' });
    assert.equal((await autofillMap([{ label: 'First name', type: 'text' }])).length, 1);
    assert.deepEqual(await aiStatus(), { connected: true, ai: true, mode: 'local' });
  });
  it('page scores come from the local server; the check call is cheap', async () => {
    const p = { url: 'https://x.io/j/1', title: 'SWE', company: 'Acme' };
    assert.equal((await scorePage(p, true)).found, false);
    assert.equal((await scorePage({ ...p, description: 'd' }, false)).found, true);
  });
  it('AI not set up on the server is a clear message', async () => {
    stub.aiConfigured = false;
    await assert.rejects(autofillMap([{ label: 'First name', type: 'text' }]), (e: Error) => /AI/.test(e.message));
  });
  it('a rejected token surfaces as an auth error that names the server, not the cloud account', async () => {
    await saveModeConfig({ ...DEFAULT_MODE_CONFIG, mode: 'local', local: { baseUrl: stub.url, token: 'cas_rotatedaway' } });
    await assert.rejects(autofillMap([{ label: 'First name', type: 'text' }]), (e: Error) => !/careeragent\.fyi/.test(e.message) && /token|server/i.test(e.message));
  });
  it('resumes are listed and fetched from the local server (a path on itself is resolved against it)', async () => {
    assert.equal((await accountResumes()).length, 1);
    const r = await hostedResume(null);
    assert.equal(r?.name, 'cv.pdf');
    assert.equal(Buffer.from(r!.data, 'base64').toString(), '%PDF-1.4');
    assert.deepEqual(stub.calls.map((c) => c.path), ['/v1/resumes', '/v1/resumes', '/v1/resumes/r1/file-token', '/files/r1']);
  });
  it('no credits and no field reports leave the machine in local mode', async () => {
    assert.equal(await aiUsage(), null);
    assert.deepEqual(await sendFieldReports([{ q: 'x' }]), { sent: 0 });
    assert.equal(stub.calls.length, 0);
    assert.deepEqual(hosted, []);
  });
  it('anonymous stats still go to api.careeragent.fyi, never the local server', async () => {
    await saveSettings({ ...(await getSettings()), shareAnonymousStats: true });
    assert.equal(await sendFunnel({ url: 'https://boards.greenhouse.io/acme/jobs/1' }, 'SAVED'), true);
    assert.deepEqual(hosted, ['https://api.careeragent.fyi/v1/telemetry/funnel']);
    assert.equal(stub.calls.length, 0);
    await saveSettings({ ...(await getSettings()), shareAnonymousStats: false });
    assert.equal(await sendFunnel({ url: 'https://boards.greenhouse.io/acme/jobs/1' }, 'SAVED'), false, 'the setting still turns it off');
  });
  it('the cloud test is unaffected by the mode and uses the cloud token', async () => {
    assert.equal((await testCloud({ mode: 'hosted', token: 'cae_x', expiresAt: new Date(Date.now() + 1e6).toISOString() })).ok, true);
    assert.deepEqual(hosted, ['https://api.careeragent.fyi/v1/ai/usage']);
  });
  it('the token and keys are in no export and never cross the dashboard bridge', async () => {
    await saveModeConfig({ ...DEFAULT_MODE_CONFIG, mode: 'byok', local: { baseUrl: stub.url, token: stub.token }, byok: { kind: 'openai_compat', apiKey: 'sk-SECRETSECRET1234', model: 'm', baseUrl: '' } });
    const blob = JSON.stringify(await exportAll()) + JSON.stringify(await handleExternal({ action: 'get_state' })) + JSON.stringify(await handleExternal({ action: 'ping' }));
    assert.ok(!blob.includes(stub.token) && !blob.includes('sk-SECRETSECRET1234'));
    assert.match(blob, /"mode":"byok"/, 'ping names the mode only');
    assert.equal((await getModeConfig()).byok.apiKey, 'sk-SECRETSECRET1234', 'and the key is still stored');
  });
});
