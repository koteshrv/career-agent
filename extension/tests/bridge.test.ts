import { describe, it } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

import { isAllowedOrigin, sanitizeApplication, sanitizeProfile, handleExternal, DASHBOARD_ORIGINS } from '../src/lib/bridge';

describe('External bridge', () => {
  it('only accepts the exact dashboard origins', () => {
    const prod = ['https://careeragent.fyi/*', 'https://jobs.careeragent.fyi/*'];
    assert.strictEqual(isAllowedOrigin('https://careeragent.fyi', prod), true);
    assert.strictEqual(isAllowedOrigin('https://jobs.careeragent.fyi', prod), true);
    // Any other subdomain (a forgotten preview deploy, a hijacked CNAME) is out.
    assert.strictEqual(isAllowedOrigin('https://preview.careeragent.fyi', prod), false);
    assert.strictEqual(isAllowedOrigin('https://evil.jobs.careeragent.fyi', prod), false);
    assert.strictEqual(isAllowedOrigin('https://careeragent.fyi:8443', prod), false);
    assert.strictEqual(isAllowedOrigin('https://evil.example', prod), false);
    assert.strictEqual(isAllowedOrigin('https://careeragent.fyi.evil.example', prod), false);
    assert.strictEqual(isAllowedOrigin('http://careeragent.fyi', prod), false);
    assert.strictEqual(isAllowedOrigin('http://localhost:5174', prod), false);
    assert.strictEqual(isAllowedOrigin('not a url', prod), false);
    assert.strictEqual(isAllowedOrigin(undefined, prod), false);

    // A wildcard pattern is never honoured, even if one creeps back into the manifest.
    assert.strictEqual(isAllowedOrigin('https://x.careeragent.fyi', ['https://*.careeragent.fyi/*']), false);

    const dev = [...prod, 'http://localhost/*'];
    assert.strictEqual(isAllowedOrigin('http://localhost:5174', dev), true);
    assert.strictEqual(isAllowedOrigin('https://localhost:5174', dev), false);
    assert.strictEqual(isAllowedOrigin('http://evil.example', dev), false);

    // Without a chrome runtime (tests) the fallback is the production list.
    assert.strictEqual(isAllowedOrigin('https://careeragent.fyi'), true);
    assert.strictEqual(isAllowedOrigin('https://jobs.careeragent.fyi'), true);
    assert.strictEqual(isAllowedOrigin('https://preview.careeragent.fyi'), false);
    assert.strictEqual(isAllowedOrigin('http://localhost:5174'), false);
  });

  it('the manifest lists exactly the dashboard origins', () => {
    const cfg = readFileSync(new URL('../wxt.config.ts', import.meta.url), 'utf8');
    assert.ok(!cfg.includes('*.careeragent.fyi'));
    for (const o of DASHBOARD_ORIGINS) assert.ok(cfg.includes(`'${o}/*'`), o);
  });

  it('rejects unknown actions and malformed payloads', async () => {
    await assert.rejects(handleExternal({ action: 'dump_settings' } as any), /Unknown action/);
    await assert.rejects(handleExternal({ action: 'parse_resume_for_filters', payload: { fileData: 'not base64 !!' } }), /no longer run inside the extension/);
    await assert.rejects(handleExternal({ action: 'delete_application', payload: {} }), /id is required/);
  });

  it('never exposes settings through get_state', async () => {
    const state = (await handleExternal({ action: 'get_state' })) as Record<string, unknown>;
    assert.deepStrictEqual(Object.keys(state).sort(), ['applications', 'profile']);
  });

  it('clamps and validates application records', () => {
    const app = sanitizeApplication({
      id: 'app_1',
      title: 'Engineer',
      company: 'Acme',
      url: 'https://acme.example/jobs/1',
      status: 'BOGUS',
      notes: 'x'.repeat(10_000),
      __proto__: { polluted: true },
    });
    assert.strictEqual(app.status, 'APPLIED');
    assert.strictEqual(app.notes!.length, 5000);
    assert.strictEqual((app as any).polluted, undefined);
    assert.throws(() => sanitizeApplication({ id: 'x', title: 't', company: 'c', url: 'javascript:alert(1)' }), /http/);
    assert.throws(() => sanitizeApplication({ title: 't', company: 'c' }), /required/);
  });

  it('keeps rich profile fields but drops unknown work-auth values', () => {
    const p = sanitizeProfile({ firstName: 'Sarah', workAuthorization: 'MARTIAN', skills: ['Go', 42, 'Rust'] });
    assert.strictEqual(p.workAuthorization, '');
    assert.deepStrictEqual(p.skills, ['Go', 'Rust']);
  });
});

describe('Content scripts stay out of storage', () => {
  it('never import storage.ts or backend.ts (the backend login lives only in background/popup contexts)', () => {
    for (const file of ['entrypoints/content.ts', 'entrypoints/jobboards.content.ts', 'src/lib/inline/index.ts', 'src/lib/autofill/index.ts', 'src/lib/extractors/index.ts', 'src/lib/ai-client.ts', 'src/lib/jobboards.ts']) {
      const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
      assert.ok(!/from ['"][^'"]*(storage|backend)['"]/.test(src), `${file} imports storage or backend`);
    }
  });
});
