import http from 'node:http';
const J = (res, o, c = 200) => { res.writeHead(c, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }); res.end(JSON.stringify(o)); };
const body = (req) => new Promise((r) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
export const log = [];
const ANS = [
  [/address/i, 'Indiranagar, Bengaluru, Karnataka 560038, India'],
];
const MAP = (l) => /notice/i.test(l) ? 'noticeDays' : /current ctc/i.test(l) ? 'currentCtcLpa' : /salary expect|expected/i.test(l) ? 'expectedCtcLpa' : /linkedin/i.test(l) ? 'linkedinUrl' : 'unknown';
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') return J(res, {});
  if (u.pathname === '/file.pdf') { res.writeHead(200, { 'content-type': 'application/pdf', 'access-control-allow-origin': '*' }); return res.end(PDF); }
  const b = req.method === 'POST' ? await body(req) : {};
  log.push(`${req.method} ${u.pathname}`);
  switch (u.pathname) {
    case '/v1/ai/usage': return J(res, { plan: 'free', monthly_credits: { used: 3.5, total: 10, bonus: 0, resets_at: '2026-12-01T00:00:00Z' }, by_feature: { ai_evaluate: 3, autofill_map: 2, draft_answer: 2 } });
    case '/v1/ai/score-page':
      if (b.check) return J(res, { found: false });
      await new Promise((r) => setTimeout(r, 6500));
      return J(res, { found: true, cached: false, result: { score: 82, verdict: 'PASS', reason: 'Your five years running enterprise networks (routing, switching, VLANs and BGP) cover what this role asks for. The posting also lists ServiceNow and Nagios, which you have used. Wireless and 5G are listed as a plus, not a requirement.', matches: ['Routing and switching', 'BGP', 'VLAN', 'ServiceNow', 'Nagios'], gaps: ['4G/5G networks', 'Wireless controllers'] } });
    case '/v1/ai/autofill-map': return J(res, { mappings: (b.fields || []).map((f) => ({ label: f.label, key: MAP(String(f.label)) })) });
    case '/v1/ai/answer-form': await new Promise((r) => setTimeout(r, 1500)); return J(res, { answers: (b.questions || []).flatMap((q) => { const m = ANS.find(([re]) => re.test(q.q)); return m ? [{ n: q.n, a: m[1] }] : []; }) });
    case '/v1/resumes': return J(res, { resumes: [{ id: 'r1', filename: 'Alex_Rivera_Resume.pdf', content_type: 'application/pdf', size: PDF.length, is_primary: true }] });
    case '/v1/resumes/r1/file-token': return J(res, { url: 'http://127.0.0.1:8791/file.pdf' });
    case '/v1/auth/extension-token/refresh': return J(res, {}, 404);
    case '/v1/intelligence/company/gruve': return J(res, {}, 404);
    default: return J(res, { ok: true });
  }
}).listen(8791, '127.0.0.1');

// ---- the fixture job page, served for the Greenhouse-style host
const PAGE = (await import('node:fs')).readFileSync(new URL('./job.html', import.meta.url), 'utf8');
http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE); }).listen(8090, '127.0.0.1');
console.log('up');
