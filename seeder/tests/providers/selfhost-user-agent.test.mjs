// Self-host mode (CAREERAGENT_USER_AGENT): every provider request identifies the crawler, also where a provider asks
// for a browser identity; CRAWL_BROWSER_UA=1 restores it. Env is read at import, so each case runs in a child process.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const HTTP = fileURLToPath(new URL('../../sources/providers/_http.mjs', import.meta.url));
const run = promisify(execFile);

async function seen(env) {
  const agents = [];
  const server = http.createServer((req, res) => { agents.push(req.headers['user-agent']); res.end('[]'); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const script = `const h = await import(${JSON.stringify(HTTP)}); const ctx = h.makeHttpCtx();
    await ctx.fetchJson('https://api.lever.co/v0/postings/a');
    await ctx.fetchJson('https://api.lever.co/v0/postings/b', { headers: { 'user-agent': h.BROWSER_LIKE_USER_AGENT } });
    await ctx.fetchJson('https://api.lever.co/v0/postings/c', { headers: { 'User-Agent': 'Mozilla/5.0 (X11) Chrome/1' } });`;
  try {
    await run(process.execPath, ['--input-type=module', '-e', script],
      { env: { ...process.env, CAREERAGENT_FIXTURE_ORIGIN: `http://127.0.0.1:${server.address().port}`, ...env } });
  } finally { server.close(); }
  return agents;
}

test('self-host: one identifying User-Agent on every request, browser ones included', async () => {
  const ua = 'CareerAgent-selfhost/0.0.0-test';
  assert.deepEqual(await seen({ CAREERAGENT_USER_AGENT: ua, CRAWL_BROWSER_UA: '' }), [ua, ua, ua]);
});

test('CRAWL_BROWSER_UA=1 gives browser-asking callers their identity back', async () => {
  const ua = 'CareerAgent-selfhost/0.0.0-test';
  const [plain, browser, own] = await seen({ CAREERAGENT_USER_AGENT: ua, CRAWL_BROWSER_UA: '1' });
  assert.equal(plain, ua);
  assert.match(browser, /^Mozilla\/5\.0 .*Chrome/);
  assert.equal(own, 'Mozilla/5.0 (X11) Chrome/1');
});

test('hosted pipeline (no CAREERAGENT_USER_AGENT): unchanged', async () => {
  const [plain, browser] = await seen({ CAREERAGENT_USER_AGENT: '', CRAWL_BROWSER_UA: '' });
  assert.match(plain, /career-agent\/1\.0/);
  assert.match(browser, /Chrome/);
});
