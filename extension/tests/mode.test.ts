import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  routeFor, viewOf, sanitizeModeConfig, normalizeBase, originsFor, requestOrigins, connectAllowed, byokReady, providerBase,
  DEFAULT_MODE_CONFIG, DEFAULT_LOCAL_URL, BRIDGE_URL, type ModeConfig, type Op,
} from '../src/lib/mode';
import { connectSrc, API_HOST } from '../src/lib/hosts';
import type { Connection } from '../src/types';

const LATER = new Date(Date.now() + 7 * 86_400_000).toISOString();
const SIGNED_IN: Connection = { mode: 'hosted', token: 'cae_abc', expiresAt: LATER, email: 'p@x.io' };
const SIGNED_OUT: Connection = { mode: 'none' };
const cfg = (patch: Partial<ModeConfig> & { local?: Partial<ModeConfig['local']>; byok?: Partial<ModeConfig['byok']> }): ModeConfig => ({
  mode: patch.mode ?? 'cloud',
  local: { ...DEFAULT_MODE_CONFIG.local, ...patch.local },
  byok: { ...DEFAULT_MODE_CONFIG.byok, ...patch.byok },
});
const OPS: Op[] = ['autofill-map', 'answer-form', 'score-page', 'usage', 'resumes', 'field-reports', 'stats'];

describe('routeFor: where each call goes in each mode', () => {
  it('cloud sends AI and account calls to the hosted API with the cae_ token, and refuses them when signed out', () => {
    for (const op of ['autofill-map', 'answer-form', 'score-page', 'usage', 'resumes', 'field-reports'] as Op[]) {
      assert.deepEqual(routeFor(op, cfg({}), SIGNED_IN), { to: 'server', mode: 'cloud', base: API_HOST, token: 'cae_abc' }, op);
    }
    assert.equal((routeFor('answer-form', cfg({}), SIGNED_OUT) as { code: string }).code, 'NOT_CONNECTED');
    assert.equal((routeFor('answer-form', cfg({}), { ...SIGNED_IN, expiresAt: '2020-01-01T00:00:00Z' }) as { code: string }).code, 'UNAUTHENTICATED');
    const missing = routeFor('autofill-map', cfg({}), { ...SIGNED_IN, aiMissing: true, aiMissingAt: Date.now() });
    assert.equal((missing as { code: string }).code, 'AI_UNAVAILABLE');
    assert.equal(routeFor('resumes', cfg({}), { ...SIGNED_IN, aiMissing: true, aiMissingAt: Date.now() }).to, 'server', 'a missing AI route does not hide account resumes');
  });

  it('local sends the same /v1 calls to the user\'s server with the cas_ token, never the cloud token', () => {
    const c = cfg({ mode: 'local', local: { baseUrl: 'http://localhost:9000', token: 'cas_abc' } });
    for (const op of ['autofill-map', 'answer-form', 'score-page', 'resumes'] as Op[]) {
      assert.deepEqual(routeFor(op, c, SIGNED_IN), { to: 'server', mode: 'local', base: 'http://localhost:9000', token: 'cas_abc' }, op);
    }
    assert.equal(routeFor('usage', c, SIGNED_IN).to, 'none', 'no credits locally');
    assert.equal(routeFor('field-reports', c, SIGNED_IN).to, 'none', 'field reports need a hosted account');
    assert.equal((routeFor('answer-form', cfg({ mode: 'local' }), SIGNED_IN) as { code: string }).code, 'NOT_CONNECTED', 'no token yet');
  });

  it('byok sends AI to the provider, and says plainly why the index features are hidden', () => {
    const c = cfg({ mode: 'byok', byok: { kind: 'anthropic', apiKey: 'sk-ant-xyz', model: 'claude-haiku-5-5' } });
    for (const op of ['autofill-map', 'answer-form'] as Op[]) assert.equal(routeFor(op, c, SIGNED_IN).to, 'provider', op);
    for (const op of ['score-page', 'usage', 'resumes', 'field-reports'] as Op[]) {
      const r = routeFor(op, c, SIGNED_IN);
      assert.equal(r.to, 'none', op);
      assert.equal((r as { code: string }).code, 'NOT_SUPPORTED');
      assert.match((r as { reason: string }).reason, /^[A-Z].{30,}\.$/);
    }
    assert.equal((routeFor('answer-form', cfg({ mode: 'byok' }), SIGNED_IN) as { code: string }).code, 'NOT_CONNECTED', 'no key yet');
  });

  it('anonymous stats always go to the hosted API, in every mode', () => {
    for (const mode of ['cloud', 'local', 'byok'] as const) {
      const c = cfg({ mode, local: { baseUrl: 'http://localhost:9000', token: 'cas_abc' }, byok: { apiKey: 'k'.repeat(10) } });
      assert.deepEqual(routeFor('stats', c, SIGNED_OUT), { to: 'server', mode: 'cloud', base: API_HOST }, mode);
    }
  });

  it('every op has an answer in every mode (no scattered fallbacks)', () => {
    for (const mode of ['cloud', 'local', 'byok'] as const) for (const op of OPS) assert.ok(routeFor(op, cfg({ mode }), SIGNED_OUT).to);
  });
});

describe('viewOf: what the panel shows', () => {
  it('cloud autofill needs the account; local and byok never do', () => {
    assert.equal(viewOf(cfg({}), SIGNED_OUT).autofillNeedsAccount, true);
    assert.equal(viewOf(cfg({ mode: 'local' }), SIGNED_OUT).autofillNeedsAccount, false);
    assert.equal(viewOf(cfg({ mode: 'byok' }), SIGNED_OUT).autofillNeedsAccount, false);
  });
  it('byok hides scores and account resumes; local keeps them', () => {
    const b = viewOf(cfg({ mode: 'byok', byok: { apiKey: 'AIza' + 'x'.repeat(30) } }), SIGNED_OUT);
    assert.deepEqual([b.ai, b.score, b.accountResumes, b.label], [true, false, false, 'Own key']);
    const l = viewOf(cfg({ mode: 'local', local: { token: 'cas_abc' } }), SIGNED_OUT);
    assert.deepEqual([l.ai, l.score, l.accountResumes, l.label], [true, true, true, 'Local']);
    assert.equal(viewOf(cfg({ mode: 'local' }), SIGNED_OUT).label, 'Add token');
  });
  it('cloud shows the signed-in account as before', () => {
    const v = viewOf(cfg({}), SIGNED_IN);
    assert.deepEqual([v.configured, v.who, v.label], [true, 'p@x.io', 'Connected']);
    assert.equal(viewOf(cfg({}), SIGNED_OUT).label, 'Not connected');
  });
});

describe('config validation (what storage may hold)', () => {
  it('a hand-edited or old store reads as a valid config and never throws', () => {
    for (const bad of [null, undefined, 7, 'x', [], { mode: 'evil' }, { local: 5, byok: 'x' }]) {
      const c = sanitizeModeConfig(bad);
      assert.equal(c.mode, 'cloud');
      assert.equal(c.local.baseUrl, DEFAULT_LOCAL_URL);
      assert.equal(c.byok.kind, 'gemini');
    }
  });
  it('plain http is for this machine only, so a key or token never crosses a network in the clear', () => {
    assert.equal(normalizeBase('http://localhost:8080/'), 'http://localhost:8080');
    assert.equal(normalizeBase(BRIDGE_URL), 'http://localhost:8765/v1');
    assert.equal(normalizeBase('http://192.168.1.5:8080'), null);
    assert.equal(normalizeBase('http://example.com'), null);
    assert.equal(normalizeBase('https://api.openai.com/v1/'), 'https://api.openai.com/v1');
    assert.equal(normalizeBase('javascript:alert(1)'), null);
    assert.equal(normalizeBase('https://user:pw@x.io/v1?k=1#f'), 'https://x.io/v1', 'credentials, query and fragment dropped');
  });
  it('a token must be a cas_ token; a key loses stray whitespace; a bad model falls back to the default', () => {
    const c = sanitizeModeConfig({ mode: 'byok', local: { token: 'cae_notlocal' }, byok: { kind: 'openai_compat', apiKey: ' sk-abc def\n', model: 'bad model!!', baseUrl: 'ftp://x' } });
    assert.equal(c.local.token, '');
    assert.equal(c.byok.apiKey, 'sk-abcdef');
    assert.equal(c.byok.model, 'gpt-5-mini');
    assert.equal(c.byok.baseUrl, '');
  });
  it('an OpenAI-compatible key is optional only for a local server (Ollama, the CLI bridge)', () => {
    assert.equal(byokReady({ kind: 'openai_compat', apiKey: '', model: 'llama3', baseUrl: 'http://localhost:11434/v1' }), true);
    assert.equal(byokReady({ kind: 'openai_compat', apiKey: '', model: 'gpt-5-mini', baseUrl: '' }), false);
    assert.equal(byokReady({ kind: 'gemini', apiKey: '', model: 'gemini-flash-latest', baseUrl: '' }), false);
    assert.equal(providerBase({ kind: 'openai_compat', apiKey: '', model: 'm', baseUrl: BRIDGE_URL }), BRIDGE_URL);
  });
});

describe('permissions: asked for at the moment the user picks the mode', () => {
  const api = (held: boolean, grant: boolean) => {
    const calls: string[][] = [];
    return { calls, contains: async () => held, request: async (p: { origins: string[] }) => { calls.push(p.origins); return grant; } };
  };
  it('names the local server or the provider origin (port ignored), and nothing for cloud', () => {
    assert.deepEqual(originsFor(cfg({ mode: 'local', local: { baseUrl: 'http://localhost:9000' } })), ['http://localhost/*']);
    assert.deepEqual(originsFor(cfg({ mode: 'byok', byok: { kind: 'anthropic' } })), ['https://api.anthropic.com/*']);
    assert.deepEqual(originsFor(cfg({ mode: 'byok', byok: { kind: 'openai_compat', baseUrl: BRIDGE_URL } })), ['http://localhost/*']);
    assert.deepEqual(originsFor(cfg({})), []);
  });
  it('asks the browser only when access is not already held, and reports a refusal', async () => {
    const need = cfg({ mode: 'byok', byok: { kind: 'gemini' } });
    const a = api(false, true);
    assert.equal(await requestOrigins(need, a), true);
    assert.deepEqual(a.calls, [['https://generativelanguage.googleapis.com/*']]);
    const held = api(true, false);
    assert.equal(await requestOrigins(need, held), true);
    assert.equal(held.calls.length, 0, 'no prompt when already granted');
    assert.equal(await requestOrigins(need, api(false, false)), false, 'refused');
    const cloud = api(false, false);
    assert.equal(await requestOrigins(cfg({}), cloud), true);
    assert.equal(cloud.calls.length, 0, 'cloud needs no extra access');
    assert.equal(await requestOrigins(need, { contains: async () => { throw new Error('boom'); }, request: async () => true }), false, 'never throws');
  });
  it('the manifest CSP allows exactly the hosts the modes call, and nothing else', () => {
    const csp = `script-src 'self'; connect-src ${connectSrc().join(' ')}`;
    for (const ok of ['https://api.careeragent.fyi', 'https://api.anthropic.com/v1', 'https://generativelanguage.googleapis.com', 'http://localhost:8080', 'http://127.0.0.1:8765/v1', 'http://localhost:11434/v1']) assert.equal(connectAllowed(ok, csp), true, ok);
    for (const no of ['https://evil.example', 'http://example.com', 'https://api.anthropic.com.evil.io', 'http://192.168.1.5:8080']) assert.equal(connectAllowed(no, csp), false, no);
  });
  it('wxt.config.ts uses hosts.ts for connect-src and declares the optional host permissions', () => {
    const src = readFileSync(new URL('../wxt.config.ts', import.meta.url), 'utf8');
    assert.match(src, /connectSrc\(\)/);
    assert.match(src, /optional_host_permissions:\s*\[[^\]]*localhost[^\]]*127\.0\.0\.1[^\]]*https:\/\/\*\/\*/);
    assert.ok(!/connect-src[^`]*\*\s*['"`]/.test(src.replace(/\$\{[^}]*\}/g, '')), 'no wildcard in connect-src');
  });
});
