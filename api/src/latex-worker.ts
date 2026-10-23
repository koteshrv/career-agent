import { createServer } from 'node:http';
import { LatexError, latexProblem, MAX_TEX, RenderUnavailable, runPdflatex } from './saas/latex';

/**
 * The LaTeX sandbox: POST /compile with a .tex body, answers the PDF (200), {error} for a document that is refused (400)
 * or does not compile (422). Run it as its own container from the LaTeX image (Dockerfile target `latex`) with no
 * secrets in its environment, no network but the API's, and a read-only filesystem; the API reaches it at LATEX_URL.
 * It checks the document again itself, so nothing reaches pdflatex unchecked even if the API is bypassed.
 */
const json = (res: import('node:http').ServerResponse, status: number, body: object) =>
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/compile') return json(res, 404, { error: 'not found' });
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (c: Buffer) => {
    size += c.length;
    if (size > MAX_TEX * 4) req.destroy();
    else chunks.push(c);
  });
  req.on('end', async () => {
    const tex = Buffer.concat(chunks).toString('utf8');
    const problem = latexProblem(tex);
    if (problem) return json(res, 400, { error: problem });
    try {
      const pdf = await runPdflatex(tex);
      res.writeHead(200, { 'content-type': 'application/pdf' }).end(pdf);
    } catch (err) {
      if (err instanceof LatexError) json(res, 422, { error: err.message });
      else json(res, err instanceof RenderUnavailable ? 503 : 500, { error: 'compile failed' });
    }
  });
}).listen(Number(process.env.PORT) || 3100);
