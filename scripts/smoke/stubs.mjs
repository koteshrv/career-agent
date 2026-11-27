// Smoke-test stand-ins, zero dependencies. One HTTP server on :8090 inside the smoke compose network:
//   - an OpenAI-compatible AI stub:  POST /v1/chat/completions, GET /v1/models   (needs Bearer stub-key)
//   - fixture job boards, reached through the crawler's CAREERAGENT_FIXTURE_ORIGIN rewrite:
//       /boards-api.greenhouse.io/v1/boards/<token>/jobs   (Greenhouse board API shape)
//       /api.lever.co/v0/postings/<company>                 (Lever postings API shape)
//   - GET /__hits: request counts, for debugging a failed run
import http from 'node:http';

const PORT = Number(process.env.PORT || 8090);
const MARKER = 'Smoke Fixture Engineer';
const hits = {};
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const description = (where) => `<p>${MARKER} at a fixture company (${where}). You will build backend services in Go and `
  + 'TypeScript, own PostgreSQL schemas and on-call for a small product team. Requirements: 3+ years of backend '
  + 'experience, SQL, REST APIs, Docker. Location: Bengaluru, India (hybrid). Full-time.</p>';

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://stubs');
  const key = `${req.method} ${url.pathname.replace(/\/[^/]+\/(jobs)$/, '/*/$1').replace(/postings\/[^/]+$/, 'postings/*')}`;
  hits[key] = (hits[key] || 0) + 1;
  let body = '';
  for await (const c of req) body += c;

  if (url.pathname === '/__hits') return json(res, 200, hits);

  if (url.pathname.startsWith('/v1/')) {
    if (req.headers.authorization !== 'Bearer stub-key') return json(res, 401, { error: { message: 'bad key' } });
    if (req.method === 'GET' && url.pathname === '/v1/models') return json(res, 200, { object: 'list', data: [{ id: 'stub', object: 'model' }] });
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      let parsed = {};
      try { parsed = JSON.parse(body); } catch { return json(res, 400, { error: { message: 'not json' } }); }
      const wantsJson = parsed.response_format?.type?.startsWith('json');
      const content = wantsJson ? '{"ok":true,"score":72,"summary":"stub"}' : 'OK from the smoke stub.';
      if (parsed.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        return res.end(`data: ${JSON.stringify({ id: 'stub-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] })}\n\n`
          + `data: ${JSON.stringify({ id: 'stub-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      }
      return json(res, 200, { id: 'stub-1', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: parsed.model || 'stub',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
    }
    return json(res, 404, { error: { message: 'not found' } });
  }

  let m = /^\/boards-api\.greenhouse\.io\/v1\/boards\/([^/]+)\/jobs$/.exec(url.pathname);
  if (m) {
    const token = m[1];
    return json(res, 200, { jobs: [1001, 1002].map((id) => ({
      id, title: `${MARKER} ${id === 1001 ? 'I' : 'II'} (Greenhouse)`, absolute_url: `https://boards.greenhouse.io/${token}/jobs/${id}`,
      location: { name: 'Bengaluru, Karnataka, India' }, first_published: new Date(Date.now() - 86400e3).toISOString(),
      updated_at: new Date().toISOString(), content: description(`greenhouse/${token}`),
    })), meta: { total: 2 } });
  }
  m = /^\/api\.(?:eu\.)?lever\.co\/v0\/postings\/([^/]+)$/.exec(url.pathname);
  if (m) {
    const co = m[1];
    return json(res, 200, [{ id: 'smoke-lever-1', text: `${MARKER} (Lever)`, hostedUrl: `https://jobs.lever.co/${co}/smoke-lever-1`,
      applyUrl: `https://jobs.lever.co/${co}/smoke-lever-1/apply`, createdAt: Date.now() - 86400e3,
      categories: { location: 'Bengaluru, India', commitment: 'Full-time', team: 'Engineering' }, workplaceType: 'hybrid',
      descriptionPlain: description(`lever/${co}`).replace(/<[^>]+>/g, ''), description: description(`lever/${co}`), lists: [] }]);
  }
  json(res, 404, { error: 'no fixture here' });
});

server.listen(PORT, '0.0.0.0', () => console.log(`smoke stubs on :${PORT}`));
