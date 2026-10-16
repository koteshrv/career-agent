import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — breezy');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/breezy.mjs')).href);
  const p = mod.default;
  if (p.id === 'breezy') pass('id is "breezy"'); else fail('wrong id');

  if (p.detect({ careers_url: 'https://acme.breezy.hr/' })?.url === 'https://acme.breezy.hr/json') pass('detects <tenant>.breezy.hr');
  else fail('detect failed');
  for (const bad of ['http://acme.breezy.hr', 'https://acme.breezy.hr.evil.com', 'https://breezy.hr.evil.com', null]) {
    if (p.detect({ careers_url: bad }) === null) pass(`rejects ${bad}`); else fail(`accepted ${bad}`);
  }

  const json = [
    { name: 'SRE', url: 'https://acme.breezy.hr/p/abc-sre', published_date: '2026-09-01T00:00:00.000Z', location: { name: 'Bengaluru, KA', city: 'Bengaluru', is_remote: false } },
    { name: 'Writer', url: 'https://acme.breezy.hr/p/def-writer', location: { city: 'Lisbon', country: { name: 'Portugal' }, is_remote: true } },
    { name: 'Bad url', url: 'http://acme.breezy.hr/p/x' },
    { url: 'https://acme.breezy.hr/p/no-name' },
  ];
  const jobs = mod.parseBreezyResponse(json, 'Acme');
  if (jobs.length === 2) pass('drops rows without name or https url'); else fail(JSON.stringify(jobs));
  if (jobs[0].location === 'Bengaluru, KA' && jobs[0].postedAt === Date.parse('2026-09-01T00:00:00.000Z')) pass('location.name + postedAt'); else fail(JSON.stringify(jobs[0]));
  if (jobs[1].location === 'Lisbon, Portugal, Remote') pass('assembled location + Remote'); else fail(JSON.stringify(jobs[1]));
  if (mod.parseBreezyResponse({ not: 'array' }, 'A').length === 0) pass('non-array -> []'); else fail('non-array');
} catch (e) { fail(`breezy tests crashed: ${e.message}`); }
