import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — comeet');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/comeet.mjs')).href);
  const p = mod.default;
  const api = 'https://www.comeet.co/careers-api/2.0/company/AB.123/positions?token=SECRET';
  if (p.id === 'comeet') pass('id is "comeet"'); else fail('wrong id');

  const hit = p.detect({ api });
  if (hit && !hit.url.includes('SECRET')) pass('detect redacts the token'); else fail(JSON.stringify(hit));
  for (const bad of ['http://www.comeet.co/careers-api/x', 'https://evil.com/careers-api/x', 'https://www.comeet.co/other', null]) {
    if (p.detect({ api: bad }) === null) pass(`rejects ${bad}`); else fail(`accepted ${bad}`);
  }

  // fetch() must add details=true so the list payload carries JDs
  let seen = '';
  await p.fetch({ name: 'X', api }, { fetchJson: async (u) => { seen = u; return []; } });
  if (seen.includes('details=true') && seen.includes('token=SECRET')) pass('fetch requests details=true and keeps token'); else fail(seen);

  const json = [
    { name: 'Backend Dev', url_active_page: 'https://acme.com/careers/x', location: { name: 'India, Pune', is_remote: true }, time_updated: '2026-10-01T00:00:00Z',
      details: [{ name: 'Description', value: '<p>Build &amp; ship</p>' }, { name: 'Requirements', value: '<ul><li>Go</li></ul>' }] },
    { name: 'No loc', url_comeet_hosted_page: 'https://www.comeet.com/jobs/a/b/c', location: null },
    { name: 'No url', location: null },
    null,
  ];
  const jobs = mod.parseComeetResponse(json, 'Acme');
  if (jobs.length === 2) pass('drops rows without title/url'); else fail(JSON.stringify(jobs));
  if (jobs[0].description === 'Build & ship Go') pass('inline description from details'); else fail(JSON.stringify(jobs[0]));
  if (jobs[0].location === 'India, Pune, Remote' && jobs[1].location === '') pass('locations (incl. null)'); else fail(JSON.stringify(jobs));
  if (!('description' in jobs[1])) pass('no description key when absent'); else fail('description present');
} catch (e) { fail(`comeet tests crashed: ${e.message}`); }
