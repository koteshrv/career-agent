import { describe, expect, it } from 'vitest';
import { BRIDGE_ORIGIN, probeBridge, savedBridgeKey } from '../src/selfhost/bridge';

type Seen = { url: string; auth?: string };
const fake = (routes: Record<string, (auth?: string) => Response | Promise<Response>>) => {
  const seen: Seen[] = [];
  const f = (async (url: any, init: any = {}) => {
    const auth = init.headers?.authorization;
    seen.push({ url: String(url), auth });
    const route = routes[new URL(String(url)).pathname];
    if (!route) throw new TypeError('fetch failed');
    return route(auth);
  }) as typeof fetch;
  return { f, seen };
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

describe('CLI bridge detection', () => {
  it('not running: found false, nothing else asked', async () => {
    const { f, seen } = fake({});
    expect(await probeBridge('cab_x', f)).toEqual({ found: false, version: null, base_url: `${BRIDGE_ORIGIN}/v1`, models: null, key_ok: null });
    expect(seen.map((s) => s.url)).toEqual([`${BRIDGE_ORIGIN}/health`]);
  });

  it('running: version; models only with a key, which goes to the fixed bridge address only', async () => {
    const { f, seen } = fake({
      '/health': () => json({ ok: true, version: '0.1.0' }),
      '/v1/models': (auth) => auth === 'Bearer cab_good' ? json({ data: [{ id: 'claude-cli' }, { id: 'agy-cli' }, { id: '<script>' }] }) : json({ error: 'no' }, 401),
    });
    expect(await probeBridge(undefined, f)).toMatchObject({ found: true, version: '0.1.0', models: null, key_ok: null });
    expect(await probeBridge('cab_good', f)).toMatchObject({ found: true, models: ['claude-cli', 'agy-cli'], key_ok: true });
    expect(await probeBridge('cab_bad', f)).toMatchObject({ found: true, models: null, key_ok: false });
    expect(seen.every((s) => s.url.startsWith(`${BRIDGE_ORIGIN}/`))).toBe(true);
  });

  it('something else on the port is not a bridge', async () => {
    expect((await probeBridge('k', fake({ '/health': () => json({ status: 'up' }) }).f)).found).toBe(false);
    expect((await probeBridge('k', fake({ '/health': () => new Response('<html>', { status: 200 }) }).f)).found).toBe(false);
  });

  it('the saved key is used only when the saved provider is the bridge itself', () => {
    expect(savedBridgeKey({ kind: 'openai_compat', base_url: 'http://host.docker.internal:8765/v1', model: 'default', api_key: 'cab_s' })).toBe('cab_s');
    expect(savedBridgeKey({ kind: 'openai_compat', base_url: 'https://openrouter.ai/api/v1', model: 'm', api_key: 'sk-or' })).toBeUndefined();
    expect(savedBridgeKey({ kind: 'gemini', model: 'g', api_key: 'AIza' })).toBeUndefined();
    expect(savedBridgeKey(null)).toBeUndefined();
  });
});
