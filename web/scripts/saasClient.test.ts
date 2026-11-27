import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// client.ts imports without extensions and reads Vite's import.meta.env; node has neither.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try { return nextResolve(specifier, context); } catch { return nextResolve(`${specifier}.ts`, context); }
  },
  load(url, context, nextLoad) {
    const r = nextLoad(url, context);
    return url.includes('/src/lib/') ? { ...r, source: String(r.source).replaceAll('import.meta.env', '({})') } : r;
  },
});
const { saas } = await import('../src/lib/saas/client.ts');

test('body-less mutations still send content-type: application/json (the API 415s without it); GETs do not', async () => {
  const seen: Array<[string, string | undefined]> = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push([`${init.method ?? 'GET'} ${new URL(url).pathname}`, (init.headers as Record<string, string>)['content-type']]);
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  await saas().signOut();
  await saas().deleteAccount();
  await saas().setPrimaryResume('r1');
  await saas().getSession();
  assert.deepEqual(seen, [
    ['POST /v1/auth/signout', 'application/json'],
    ['DELETE /v1/account', 'application/json'],
    ['PUT /v1/resumes/r1/primary', 'application/json'],
    ['GET /v1/auth/session', undefined],
  ]);
});

test('listCandidates asks for the vector ranking with a limit and returns the body as is', async () => {
  const seen: string[] = [];
  const body = { mode: 'vector', candidates: [{ job: { id: 'j1' }, similarity: 0.8, score: null }] };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push(`${init.method ?? 'GET'} ${new URL(url).pathname}${new URL(url).search}`);
    return Response.json(body);
  }) as typeof fetch;
  assert.deepEqual(await saas().listCandidates(100), body);
  await saas().listCandidates();
  assert.deepEqual(seen, ['GET /v1/matches/candidates?limit=100', 'GET /v1/matches/candidates?limit=50']);
});

test('putProfile sends resume_text in the JSON body', async () => {
  let sentBody: Record<string, unknown> | null = null;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    sentBody = JSON.parse(String(init.body));
    return Response.json({ profile: sentBody });
  }) as typeof fetch;

  const longText = 'A'.repeat(7000);
  const trimmed = longText.slice(0, 6000);
  const profile = {
    skills: ['TypeScript'],
    target_roles: ['Engineer'],
    locations: ['Remote'],
    excludes: [],
    min_score: 70,
    digest_enabled: false,
    resume_text: trimmed,
  };
  const res = await saas().putProfile(profile);
  assert.equal(res.profile.resume_text, trimmed);
  assert.equal(sentBody?.resume_text, trimmed);
  assert.equal((sentBody?.resume_text as string).length, 6000);
});

test('rankAll sends POST /v1/matches/rank-all with JSON body and rankAllStatus sends GET', async () => {
  const seen: Array<{ method: string; path: string; body?: unknown; contentType?: string }> = [];
  const statusBody = { state: 'running', depth: 3000, progress: { scanned: 10, total_estimate: 200 } };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({
      method: init.method ?? 'GET',
      path: new URL(url).pathname,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      contentType: (init.headers as Record<string, string>)?.['content-type'],
    });
    return Response.json(statusBody);
  }) as typeof fetch;

  const filters = { q: 'react', country: 'IN' };
  const r1 = await saas().rankAll(filters);
  assert.deepEqual(r1, statusBody);

  const r2 = await saas().rankAllStatus();
  assert.deepEqual(r2, statusBody);

  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0], {
    method: 'POST',
    path: '/v1/matches/rank-all',
    body: { filters },
    contentType: 'application/json',
  });
  assert.deepEqual(seen[1], {
    method: 'GET',
    path: '/v1/matches/rank-all/status',
    body: undefined,
    contentType: undefined,
  });
});


test('resumeChat posts the turn as JSON; 403 draft_token_invalid and 429 chat_limit come back with their code', async () => {
  const seen: Array<{ path: string; body: Record<string, unknown> }> = [];
  let status = 200;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ path: `${init.method} ${new URL(url).pathname}`, body: JSON.parse(String(init.body)) });
    if (status === 403) return Response.json({ error: 'Tailor again.', code: 'draft_token_invalid' }, { status });
    if (status === 429) return Response.json({ error: 'Used up.', code: 'chat_limit' }, { status });
    return Response.json({ reply: 'Done', tex: 'b', edits: [], changes: [], rejected: [], warnings: [], turns_left: 49 });
  }) as typeof fetch;
  const input = { draft_token: 't', job_id: '00000000-0000-0000-0000-000000000000', tex: 'a', messages: [{ role: 'user' as const, content: 'shorter' }] };
  assert.equal((await saas().resumeChat(input)).turns_left, 49);
  assert.deepEqual(seen[0], { path: 'POST /v1/ai/resume-chat', body: input });
  for (const [s, code] of [[403, 'draft_token_invalid'], [429, 'chat_limit']] as const) {
    status = s;
    await assert.rejects(saas().resumeChat(input), (e: { status: number; code: string }) => e.status === s && e.code === code);
  }
});
