import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — rippling');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/rippling.mjs')).href);
  const provider = mod.default;
  if (provider.id === 'rippling') pass('rippling.id is "rippling"'); else fail('wrong provider id');
  const api = 'https://api.rippling.com/platform/api/ats/v1/board/rippling/jobs';
  if (provider.detect({ name: 'X', careers_url: 'https://ats.rippling.com/rippling/jobs' })?.url === api) pass('careers URL → board API'); else fail('detect failed');
  for (const bad of ['http://ats.rippling.com/rippling/jobs', 'https://evil.example/rippling/jobs', 'https://ats.rippling.com/a%2Fb/jobs', 'https://ats.rippling.com/', null]) {
    if (provider.detect({ name: 'X', careers_url: bad }) === null) pass(`rejects ${String(bad)}`); else fail(`accepted ${String(bad)}`);
  }
  const json = [
    { uuid: '1', name: ' Software Engineer II ', department: { label: 'Eng' }, url: 'https://ats.rippling.com/rippling/jobs/1', workLocation: { label: 'Bengaluru, India' } },
    { uuid: '2', name: 'Off-host', url: 'https://evil.example/2', workLocation: { label: 'X' } },
    { uuid: '3', name: '', url: 'https://ats.rippling.com/rippling/jobs/3' },
    { uuid: '4', name: 'String loc', url: 'https://ats.rippling.com/rippling/jobs/4', workLocation: 'Remote' },
  ];
  const jobs = mod.parseRipplingResponse(json, 'Rippling');
  if (jobs.length === 2 && jobs[0].title === 'Software Engineer II' && jobs[0].location === 'Bengaluru, India' && jobs[1].location === 'Remote') pass('parses title/url/location, drops off-host and untitled'); else fail(`parse failed ${JSON.stringify(jobs)}`);
  if (mod.parseRipplingResponse({ not: 'array' }, 'X').length === 0) pass('non-array → []'); else fail('non-array not empty');
  const calls = [];
  const out = await provider.fetch({ name: 'Rippling', careers_url: 'https://ats.rippling.com/rippling/jobs' }, { fetchJson: async (u, o) => { calls.push([u, o]); return json; } });
  if (out.length === 2 && calls[0][0] === api && calls[0][1].redirect === 'error') pass('fetch hits the board API with redirect:error'); else fail(`fetch failed ${JSON.stringify(calls)}`);
} catch (e) {
  fail(`rippling test crashed: ${e.stack || e.message}`);
}
