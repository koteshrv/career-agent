// The smoke assertions, run by scripts/smoke.sh against a running stack: node scripts/smoke/check.mjs http://localhost:18080
// Zero dependencies (Node 18+). Each step prints one line; the first failure exits 1.
import fs from 'node:fs';
import http from 'node:http';

const BASE = (process.argv[2] || 'http://localhost:18080').replace(/\/$/, '');
const CRAWL_TIMEOUT_MS = Number(process.env.SMOKE_CRAWL_TIMEOUT_MS || 240_000);
const MARKER = 'Smoke Fixture Engineer';
let cookie = '';
let token = '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(path, { method = 'GET', body, auth = 'cookie', headers = {}, form } = {}) {
  const h = { ...headers };
  if (auth === 'cookie' && cookie) h.cookie = cookie;
  if (auth === 'bearer') h.authorization = `Bearer ${token}`;
  if (method !== 'GET' && auth === 'cookie') h.origin ??= BASE;
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(BASE + path, { method, headers: h, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined), redirect: 'manual' });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, headers: res.headers, text, json };
}
function expect(cond, msg, detail) {
  if (!cond) {
    console.error(`FAIL  ${msg}${detail ? `\n      ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 600)}` : ''}`);
    process.exit(1);
  }
  console.log(`ok    ${msg}`);
}
const firstArray = (b) => Array.isArray(b) ? b : Object.values(b || {}).find(Array.isArray) || [];

// 1. web and health
let r = await call('/', { auth: 'none' });
expect(r.status === 200 && /<html/i.test(r.text), 'web: GET / is the app (200, html)', r.status);
r = await call('/health', { auth: 'none' });
expect(r.status === 200, 'api: GET /health through the web proxy', r.text);
// fetch() drops a custom Host header, so this one goes through node:http.
const hostStatus = await new Promise((resolve, reject) => {
  http.get(`${BASE}/v1/selfhost/status`, { headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
});
expect(hostStatus === 421 || hostStatus === 400 || hostStatus === 403, `api: foreign Host header refused (${hostStatus})`);

// 2. login (no SELFHOST_PASSWORD) -> session cookie; CSRF guard
r = await call('/v1/selfhost/login', { method: 'POST', body: {}, auth: 'none', headers: { origin: BASE } });
const setCookie = r.headers.get('set-cookie') || '';
expect(r.status === 200 && /ca_session=/.test(setCookie), 'login: POST /v1/selfhost/login sets ca_session', { status: r.status, body: r.text });
expect(/httponly/i.test(setCookie) && /samesite=strict/i.test(setCookie), 'login: cookie is HttpOnly + SameSite=Strict', setCookie);
cookie = setCookie.split(';')[0];
r = await call('/v1/selfhost/schedule', { method: 'PUT', body: { every_hours: 0 }, headers: { origin: 'http://evil.example' } });
expect(r.status === 403, `csrf: state change from a foreign Origin refused (${r.status})`, r.text);

// 3. status and token
r = await call('/v1/selfhost/status');
expect(r.status === 200 && r.json?.version, 'status: GET /v1/selfhost/status', r.text);
r = await call('/v1/selfhost/token');
token = r.json?.token || '';
expect(r.status === 200 && /^cas_/.test(token), 'token: GET /v1/selfhost/token from the web session', r.text);

// 4. extension token: accepted as Bearer, wrong token refused, token route not readable by Bearer
r = await call('/v1/selfhost/status', { auth: 'bearer' });
expect(r.status === 200, 'extension: Bearer token accepted on /v1/selfhost/status', r.text);
r = await call('/v1/selfhost/status', { auth: 'none', headers: { authorization: 'Bearer cas_wrongwrongwrongwrongwrong' } });
expect(r.status === 401, `extension: wrong token refused (${r.status})`, r.text);
r = await call('/v1/selfhost/token', { auth: 'bearer' });
expect(r.status === 401 || r.status === 403, `extension: Bearer cannot read the full token (${r.status})`, r.text);
r = await call('/v1/session', { auth: 'bearer', headers: { origin: 'chrome-extension://plkniphjimejobodnkckdjndalimcicp' } });
expect(r.status === 200 && r.json?.selfhost === true, 'extension: /v1/session from the extension origin says selfhost', r.text);

// 5. AI: stub OpenAI-compatible server
r = await call('/v1/selfhost/ai', { method: 'PUT', body: { kind: 'openai_compat', base_url: 'http://stubs:8090/v1', model: 'stub', api_key: 'stub-key' } });
expect(r.status === 200 || r.status === 204, 'ai: PUT /v1/selfhost/ai (openai_compat -> stub)', r.text);
r = await call('/v1/selfhost/ai');
expect(r.status === 200 && r.json?.has_key === true && !r.text.includes('stub-key'), 'ai: GET /v1/selfhost/ai reports a key without returning it', r.text);
r = await call('/v1/selfhost/ai/test', { method: 'POST', body: {} });
expect(r.status === 200 && r.json?.ok === true, 'ai: POST /v1/selfhost/ai/test ok against the stub', r.text);

// 6. boards: manual schedule (so selecting a preset starts no big crawl), presets, select one, find a Greenhouse board
r = await call('/v1/selfhost/schedule', { method: 'PUT', body: { every_hours: 0 } });
expect(r.status === 200 || r.status === 204, 'schedule: PUT /v1/selfhost/schedule manual only', r.text);
// The crawler loads the catalog only after the api reports schema_ready: poll for it.
let presets = [];
for (const t0 = Date.now(); Date.now() - t0 < 60_000; await sleep(2000)) {
  r = await call('/v1/selfhost/boards/presets');
  presets = firstArray(r.json);
  if (r.status === 200 && presets.length > 0) break;
}
expect(r.status === 200 && presets.length > 0, `boards: ${presets.length} presets`, r.text);
const preset = presets.find((p) => p.id === 'product-startups') || presets[0];
r = await call('/v1/selfhost/boards', { method: 'PUT', body: { preset: preset.id } });
expect(r.status === 200 || r.status === 204, `boards: select preset ${preset.id}`, r.text);
r = await call('/v1/selfhost/boards?selected=true&limit=5');
expect(r.status === 200 && firstArray(r.json).length > 0, 'boards: preset boards are selected', r.text);
r = await call('/v1/selfhost/boards?provider=greenhouse&limit=1');
const board = firstArray(r.json)[0];
expect(r.status === 200 && board?.id, `boards: a greenhouse board to crawl (${board?.id})`, r.text);
await call('/v1/selfhost/boards', { method: 'PUT', body: { select: [board.id] } });

// 7. crawl it against the fixture server
const runsBefore = new Set(firstArray((await call('/v1/selfhost/crawl/runs')).json).map((x) => x.id));
r = await call('/v1/selfhost/crawl', { method: 'POST', body: { board_ids: [board.id] } });
expect(r.status === 202 && r.json?.request_id, 'crawl: POST /v1/selfhost/crawl queued (202)', r.text);
let run;
for (const t0 = Date.now(); Date.now() - t0 < CRAWL_TIMEOUT_MS; await sleep(3000)) {
  const runs = firstArray((await call('/v1/selfhost/crawl/runs')).json);
  run = runs.find((x) => x.finished_at && !runsBefore.has(x.id));
  if (run) break;
}
expect(run, 'crawl: a run finished', 'no finished run within SMOKE_CRAWL_TIMEOUT_MS');
expect(run.jobs_seen > 0, `crawl: run saw ${run.jobs_seen} jobs, ${run.jobs_new} new`, run);

// 8. the fixture jobs are in the index
let found = false;
for (const t0 = Date.now(); !found && Date.now() - t0 < 60_000; await sleep(3000)) {
  for (const q of [`/v1/jobs?q=${encodeURIComponent(MARKER)}`, '/v1/jobs?sort=recent']) {
    r = await call(q);
    if (r.status === 200 && r.text.includes(MARKER)) { found = true; break; }
  }
}
expect(found, 'jobs: fixture jobs listed by /v1/jobs', r.text);

// 9. resume import with the extension token (multipart, plain text)
const form = new FormData();
form.append('file', new Blob([fs.readFileSync(new URL('./sample-resume.txt', import.meta.url))], { type: 'text/plain' }), 'sample-resume.txt');
r = await call('/v1/resumes', { method: 'POST', auth: 'bearer', form });
expect(r.status === 200 && r.json?.resume?.id, 'resume: POST /v1/resumes (Bearer, text file)', r.text);
r = await call('/v1/resumes', { auth: 'bearer' });
expect(r.status === 200 && r.text.includes('sample-resume'), 'resume: listed by GET /v1/resumes', r.text);

console.log('\nsmoke: all checks passed');
