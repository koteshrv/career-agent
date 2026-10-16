import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — pinpoint');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/pinpoint.mjs')).href);
  const p = mod.default;
  if (p.id === 'pinpoint') pass('id is "pinpoint"'); else fail('wrong id');

  if (p.detect({ careers_url: 'https://acme.pinpointhq.com' })?.url === 'https://acme.pinpointhq.com/postings.json') pass('detects <slug>.pinpointhq.com');
  else fail('detect failed');
  for (const bad of ['http://acme.pinpointhq.com', 'https://acme-.pinpointhq.com', 'https://acme.pinpointhq.com.evil.com', null]) {
    if (p.detect({ careers_url: bad }) === null) pass(`rejects ${bad}`); else fail(`accepted ${bad}`);
  }

  const json = { data: [
    { title: ' Data Engineer ', url: 'https://acme.pinpointhq.com/en/postings/1', location: { name: 'London' }, description: '<p>Do <b>data</b></p>', key_responsibilities: '<ul><li>Pipelines</li></ul>', skills_knowledge_expertise: null },
    { title: 'Analyst', url: 'https://acme.pinpointhq.com/en/postings/2', location: { city: 'Leeds', province: 'West Yorkshire' } },
    { title: '', url: 'https://acme.pinpointhq.com/en/postings/3' },
    { title: 'Bad url', url: 'ftp://x' },
  ] };
  const jobs = mod.parsePinpointResponse(json, 'Acme');
  if (jobs.length === 2) pass('drops rows without title/https url'); else fail(JSON.stringify(jobs));
  if (jobs[0].title === 'Data Engineer' && jobs[0].description === 'Do data Pipelines') pass('title trim + inline description'); else fail(JSON.stringify(jobs[0]));
  if (jobs[1].location === 'Leeds, West Yorkshire' && !('description' in jobs[1])) pass('assembled location, no empty description'); else fail(JSON.stringify(jobs[1]));
  if (mod.parsePinpointResponse({}, 'A').length === 0) pass('empty payload -> []'); else fail('empty');
} catch (e) { fail(`pinpoint tests crashed: ${e.message}`); }
