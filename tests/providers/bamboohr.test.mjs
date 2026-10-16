import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — bamboohr');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/bamboohr.mjs')).href);
  const p = mod.default;
  if (p.id === 'bamboohr') pass('id is "bamboohr"'); else fail('wrong id');

  if (p.detect({ careers_url: 'https://acme.bamboohr.com/careers' })?.url === 'https://acme.bamboohr.com/careers/list') pass('detects <tenant>.bamboohr.com');
  else fail('detect failed');
  for (const bad of ['http://acme.bamboohr.com', 'https://acme.bamboohr.com.evil.com', 'https://evil.com/acme.bamboohr.com', null]) {
    if (p.detect({ careers_url: bad }) === null) pass(`rejects ${bad}`); else fail(`accepted ${bad}`);
  }

  const json = { result: [
    { id: '7', jobOpeningName: 'QA Engineer', location: { city: 'Pune', state: 'MH' }, isRemote: null },
    { id: '8', jobOpeningName: 'Designer', location: { city: null, state: null }, isRemote: true },
    { id: '10', jobOpeningName: 'K8s Engineer', location: { city: null, state: null }, atsLocation: { country: 'India', state: 'Karnataka', city: 'Bengaluru' }, isRemote: null },
    { id: '', jobOpeningName: 'No id' },
    { id: '9' },
  ] };
  const jobs = mod.parseBambooHRResponse(json, 'Acme', 'https://acme.bamboohr.com');
  if (jobs.length === 3) pass('drops rows without id/title'); else fail(`row filter: ${JSON.stringify(jobs)}`);
  if (jobs[0].url === 'https://acme.bamboohr.com/careers/7' && jobs[0].location === 'Pune, MH') pass('builds url + location'); else fail(JSON.stringify(jobs[0]));
  if (jobs[1].location === 'Remote') pass('remote-only location'); else fail(JSON.stringify(jobs[1]));
  if (jobs[2].location === 'Bengaluru, Karnataka, India') pass('falls back to atsLocation incl. country'); else fail(JSON.stringify(jobs[2]));
  if (mod.parseBambooHRResponse(null, 'A', 'https://a.bamboohr.com').length === 0) pass('null payload -> []'); else fail('null payload');
} catch (e) { fail(`bamboohr tests crashed: ${e.message}`); }
