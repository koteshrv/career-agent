import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — icims');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/icims.mjs')).href);
  const provider = mod.default;
  const origin = 'https://careers-sas.icims.com';
  if (provider.id === 'icims') pass('icims.id is "icims"'); else fail('wrong provider id');
  if (provider.detect({ name: 'X', careers_url: `${origin}/jobs/search?ss=1` })?.url === `${origin}/jobs/search?ss=1&pr=0&in_iframe=1`) pass('detects *.icims.com portal'); else fail('detect failed');
  for (const bad of ['http://careers-x.icims.com/', 'https://evil.example/x.icims.com', null]) {
    if (provider.detect({ name: 'X', careers_url: bad }) === null) pass(`rejects ${String(bad)}`); else fail(`accepted ${String(bad)}`);
  }

  // Card shapes observed live: SAS labels the field "Job Locations", Nortal
  // "Location : Country"; a relative href and an off-origin href also occur.
  const card = (label, loc, href, title) => `<li class="iCIMS_JobCardItem"><div class="row"><div class="col-xs-6 header left">
<span class="sr-only field-label">${label}</span>
<span >
${loc}</span></div><div class="col-xs-12 title"><a href="${href}" class="iCIMS_Anchor" title="1 - ${title}">
<span class="sr-only field-label">Requisition Title</span>
<h3 >
${title}</h3></a></div></li>`;
  const html = [
    card('Job Locations', 'IN-MH-Pune', `${origin}/jobs/42603/data-engineer/job?in_iframe=1`, 'Data Engineer'),
    card('Location : Country', 'UA', '/jobs/6613/ai-engineer/job', 'AI &amp; ML Engineer'),
    card('Job Locations', 'US-NC-Cary', 'https://evil.example/jobs/1/x/job', 'Off-origin'),
  ].join('\n');
  const jobs = mod.parseIcimsSearchPage(html, origin, 'SAS');
  if (jobs.length === 2) pass('parses cards and drops the off-origin href'); else fail(`expected 2 jobs, got ${JSON.stringify(jobs)}`);
  if (jobs[0].location === 'IN-MH-Pune' && jobs[1].location === 'UA') pass('reads "Job Locations" and "Location : Country" labels'); else fail(`location parse failed ${JSON.stringify(jobs)}`);
  if (jobs[0].url === `${origin}/jobs/42603/data-engineer/job` && jobs[1].url === `${origin}/jobs/6613/ai-engineer/job`) pass('strips query and resolves relative href'); else fail('url parse failed');
  if (jobs[1].title === 'AI & ML Engineer') pass('decodes entities in title'); else fail('title entity decode failed');
  if (mod.parseIcimsSearchPage('<html></html>', origin, 'X').length === 0) pass('no cards → []'); else fail('empty page not empty');

  // fetch(): pages until empty, redirect:'error'.
  const calls = [];
  const ctx = { sleep: async () => {}, fetchText: async (u, o) => { calls.push([u, o]); return u.includes('pr=0') ? html : '<html></html>'; } };
  const out = await provider.fetch({ name: 'SAS', careers_url: `${origin}/jobs/search?ss=1` }, ctx);
  if (out.length === 2 && calls.length === 2 && calls.every(([, o]) => o.redirect === 'error') && !out.icimsTruncated) pass('fetch walks pages until empty with redirect:error'); else fail(`fetch contract failed ${JSON.stringify(calls)}`);
} catch (e) {
  fail(`icims test crashed: ${e.stack || e.message}`);
}
