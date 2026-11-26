// tests/providers/consider.test.mjs — fixture-only: CSRF handshake + cursor paging for Consider VC boards.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — consider');

try {
  const consider = (await import(pathToFileURL(join(ROOT, 'providers/consider.mjs')).href)).default;
  const eq = (name, got, want) => JSON.stringify(got) === JSON.stringify(want)
    ? pass(name) : fail(`${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);

  eq('detect needs consider_board', consider.detect({ careers_url: 'https://jobs.notion.vc/jobs' }), null);
  eq('detect rejects http / IP hosts',
    [consider.detect({ consider_board: 'x', careers_url: 'http://jobs.notion.vc/jobs' }),
      consider.detect({ consider_board: 'x', careers_url: 'https://169.254.169.254/jobs' })], [null, null]);

  // Fake transport: a board page that sets a session cookie + csrfToken, and a
  // search endpoint that rejects calls without them and pages by meta.sequence.
  const calls = [];
  const mk = (n, from) => Array.from({ length: n }, (_, i) => ({
    title: `Engineer ${from + i}`, url: `https://jobs.ashbyhq.com/acme/${from + i}`,
    companyName: 'Acme', locations: ['Berlin'], timeStamp: 1790000000000,
  }));
  const ctx = {
    async fetchResponse(url) {
      calls.push(['GET', url]);
      return new Response('<script>{"csrfToken":"tok123"}</script>', { headers: { 'set-cookie': 'session=abc; Path=/; HttpOnly' } });
    },
    async fetchJson(url, opts) {
      const body = JSON.parse(opts.body);
      calls.push(['POST', url, opts.headers['csrf-token'], opts.headers.cookie, body.meta]);
      if (opts.headers['csrf-token'] !== 'tok123') return { error: 'INVALID_CSRF' };
      return body.meta.sequence ? { jobs: mk(3, 500), meta: {} } : { jobs: mk(500, 0), meta: { sequence: 'cur1' } };
    },
  };
  const entry = { name: 'Acme VC', consider_board: 'acme', careers_url: 'https://jobs.acme.vc/jobs', consider_size: 503 };
  const jobs = await consider.fetch(consider.detect(entry) ? { ...entry } : entry, ctx);

  eq('pages with meta.sequence until consider_size', jobs.length, 503);
  eq('sends csrf-token + session cookie', [calls[1][2], calls[1][3]], ['tok123', 'session=abc']);
  eq('first page size capped at 500, second asks for the remainder',
    [calls[1][4], calls[2][4]], [{ size: 500 }, { size: 3, sequence: 'cur1' }]);
  eq('job shape', jobs[0], { title: 'Engineer 0', url: 'https://jobs.ashbyhq.com/acme/0', company: 'Acme', employer: 'Acme', location: 'Berlin', postedAt: 1790000000000 });
} catch (err) {
  fail(`consider tests crashed: ${err.stack || err.message}`);
}
