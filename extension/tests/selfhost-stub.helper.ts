/**
 * A tiny CareerAgent self-host server for tests: just the routes the extension calls (SELFHOST_CONTRACT.md §3, §4, §10),
 * plus an OpenAI-compatible /v1/chat/completions standing in for the host CLI bridge (http://localhost:8765/v1).
 * Real HTTP on 127.0.0.1, so local mode is tested through real fetch, headers and status codes.
 */
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StubCall { method: string; path: string; auth: string | undefined; body: any }
export interface Stub {
  url: string;
  token: string;
  calls: StubCall[];
  /** false: the AI routes answer 503 {code:'ai_not_configured'}, like a server with AI = none. */
  aiConfigured: boolean;
  /** What /v1/chat/completions answers. */
  chatReply: string;
  close(): Promise<void>;
}

const readBody = (req: IncomingMessage) => new Promise<string>((ok) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => ok(s)); });

export async function startStub(token = 'cas_testtoken123'): Promise<Stub> {
  const stub: Stub = { url: '', token, calls: [], aiConfigured: true, chatReply: 'OK', close: async () => {} };
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const raw = await readBody(req);
    let body: any = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { /* not JSON */ }
    const auth = req.headers.authorization;
    stub.calls.push({ method: req.method ?? 'GET', path, auth, body });
    const json = (status: number, v: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (path === '/files/r1') { res.writeHead(200, { 'Content-Type': 'application/pdf' }); return void res.end('%PDF-1.4'); }
    if (auth !== `Bearer ${token}`) return json(401, { error: 'unauthorized' });
    if (path === '/v1/selfhost/status') return json(200, { version: '1.0.0', ai: { kind: 'gemini', model: 'gemini-flash-latest', configured: stub.aiConfigured }, crawler: { state: 'idle', jobs_active: 42 }, extension: { token_hint: 'cas_te…23' } });
    if (path === '/v1/resumes') return json(200, { resumes: [{ id: 'r1', filename: 'cv.pdf', content_type: 'application/pdf', size: 8, is_primary: true }] });
    if (path === '/v1/resumes/r1/file-token') return json(200, { url: '/files/r1' });
    if (path === '/v1/chat/completions') return json(200, { choices: [{ message: { role: 'assistant', content: stub.chatReply } }] });
    if (path.startsWith('/v1/ai/')) {
      if (!stub.aiConfigured) return json(503, { code: 'ai_not_configured', error: 'Add an AI key in Settings' });
      if (path === '/v1/ai/autofill-map') return json(200, { mappings: body.fields.map((f: { label: string }) => ({ label: f.label, key: /first/i.test(f.label) ? 'firstName' : 'unknown' })) });
      if (path === '/v1/ai/answer-form') return json(200, { answers: body.questions.map((q: { n: number }) => ({ n: q.n, a: 'from the local server' })) });
      if (path === '/v1/ai/score-page') return json(200, body.check ? { found: false, credits: 0 } : { found: true, credits: 0, result: { score: 80, verdict: 'PASS', reason: 'ok', matches: [], gaps: [] } });
    }
    return json(404, { error: 'not found' });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  stub.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stub.close = () => new Promise((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  return stub;
}
