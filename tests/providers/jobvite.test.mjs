import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — jobvite');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/jobvite.mjs')).href);
  const provider = mod.default;
  if (provider.id === 'jobvite') pass('jobvite.id is "jobvite"'); else fail('wrong provider id');

  if (provider.detect({ name: 'X', company_eid: 'q6NaVfwI' })?.url === 'https://app.jobvite.com/CompanyJobs/Xml.aspx?c=q6NaVfwI') pass('company_eid → feed URL'); else fail('company_eid detect failed');
  if (provider.detect({ name: 'X', careers_url: 'https://jobs.jobvite.com/nutanix' })?.url === 'https://jobs.jobvite.com/nutanix') pass('vanity URL detected'); else fail('vanity detect failed');
  if (provider.detect({ name: 'X', careers_url: 'https://evil.example/nutanix' }) === null) pass('rejects foreign host'); else fail('accepted foreign host');
  if (mod.resolveConfiguredEid({ api: 'https://app.jobvite.com/CompanyJobs/Xml.aspx?c=abcd1234' }) === 'abcd1234') pass('eId from api ?c='); else fail('api eId failed');
  if (mod.extractEidFromBoard("var x = { companyEId: 'qKr9VfwZ', y: 1 }") === 'qKr9VfwZ') pass('scrapes companyEId from board HTML'); else fail('eId scrape failed');

  const xml = `<?xml version="1.0"?><result>
<job><id>1</id><title>Staff Engineer &amp; Lead&#8217;s</title><category>Eng</category><location>Bengaluru, India</location><date>9/2/2026</date>
<detail-url><![CDATA[http://hire.jobvite.com/job/o1]]></detail-url><apply-url><![CDATA[http://hire.jobvite.com/apply/o1]]></apply-url></job>
<job><id>2</id><title>No URL</title></job>
<job><id>3</id><title>Apply only</title><location>Pune</location><detail-url>not a url</detail-url><apply-url><![CDATA[https://hire.jobvite.com/apply/o3]]></apply-url></job>
<job><id>4</id><title></title><detail-url>https://x.example/4</detail-url></job>
</result>`;
  const jobs = mod.parseJobviteXml(xml, 'Nutanix');
  if (jobs.length === 2) pass('keeps postings with a title and a usable URL'); else fail(`expected 2, got ${JSON.stringify(jobs)}`);
  if (jobs[0].title === 'Staff Engineer & Lead’s' && jobs[0].location === 'Bengaluru, India') pass('decodes named + numeric entities'); else fail(`decode failed ${JSON.stringify(jobs[0])}`);
  if (jobs[0].url === 'https://hire.jobvite.com/job/o1' && jobs[0].postedAt === Date.parse('9/2/2026')) pass('upgrades http→https and parses M/D/YYYY'); else fail('url/date failed');
  if (jobs[1].url === 'https://hire.jobvite.com/apply/o3') pass('falls back to apply-url when detail-url is malformed'); else fail('apply-url fallback failed');
  if (mod.parseJobviteXml('', 'X').length === 0 && mod.parseJobviteXml('<job><title>x', 'X').length === 0) pass('empty / unterminated feed → []'); else fail('empty feed not empty');

  // fetch(): configured eId skips board discovery; NoJobs redirect = empty board.
  const calls = [];
  const ctx = { fetchText: async (u, o) => { calls.push([u, o]); return xml; } };
  const out = await provider.fetch({ name: 'Nutanix', company_eid: 'qKr9VfwZ' }, ctx);
  if (out.length === 2 && calls.length === 1 && calls[0][1].redirect === 'manual') pass('fetch uses the feed only when eId is configured'); else fail(`fetch failed ${JSON.stringify(calls)}`);
  const empty = await provider.fetch({ name: 'Empty', company_eid: 'zzzz9999' }, {
    fetchText: async () => { const e = new Error('redirect'); e.status = 302; e.location = 'NoJobs.htm'; throw e; },
  });
  if (Array.isArray(empty) && empty.length === 0) pass('302 → NoJobs.htm is an empty board, not an error'); else fail('NoJobs redirect not treated as empty');
} catch (e) {
  fail(`jobvite test crashed: ${e.stack || e.message}`);
}
