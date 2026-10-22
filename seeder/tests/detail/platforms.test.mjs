import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import lever from '../../sources/detail/lever.mjs';
import cars24 from '../../sources/detail/cars24.mjs';
import amazon from '../../sources/detail/amazon.mjs';
import oracle from '../../sources/detail/oraclecloud.mjs';
import greenhouse, { ghTarget } from '../../sources/detail/greenhouse.mjs';
import sr from '../../sources/detail/smartrecruiters.mjs';
import { ruleDetailer } from '../../sources/detail/_rules.mjs';

const fx = n => readFileSync(new URL(`../fixtures/detail/${n}`, import.meta.url), 'utf8');
const fxJson = n => JSON.parse(fx(n));
const httpErr = status => Object.assign(new Error(`HTTP ${status}`), { status });
// Stub ctx: records URLs; replies with a value or throws an Error.
const ctx = reply => ({ calls: [], sleep: async () => {},
  fetchJson(u) { this.calls.push(u); if (reply instanceof Error) throw reply; return reply; },
  fetchText(u) { this.calls.push(u); if (reply instanceof Error) throw reply; return reply; } });

test('lever: matches us/eu, builds api URL, combines description + lists + additional', async () => {
  const u = 'https://jobs.lever.co/spotify/5992c673-e493-48b1-bb63-9b82a4c31876';
  assert.ok(lever.matches({ url: u }));
  assert.ok(lever.matches({ url: u.replace('jobs.lever', 'jobs.eu.lever') }));
  assert.ok(!lever.matches({ url: 'https://jobs.lever.co/spotify' }));
  const c = ctx(fxJson('lever-posting.json'));
  const r = await lever.fetch({ url: u }, c);
  assert.equal(c.calls[0], 'https://api.lever.co/v0/postings/spotify/5992c673-e493-48b1-bb63-9b82a4c31876');
  assert.match(r.text, /Join our Revenue Protection team\./); // from html even though descriptionPlain is empty
  assert.match(r.text, /What You'll Do\n+- Detection & Mitigation: review flagged activity\.\n+- Tooling/);
  assert.match(r.text, /Who You Are\n+- 3\+ years in fraud ops/);
  assert.match(r.text, /equal opportunity employer\./);
  const eu = ctx(fxJson('lever-posting.json'));
  await lever.fetch({ url: u.replace('jobs.lever', 'jobs.eu.lever') }, eu);
  assert.match(eu.calls[0], /^https:\/\/api\.eu\.lever\.co\//);
});

test('lever: 404 means closed, other errors propagate', async () => {
  const u = 'https://jobs.lever.co/spotify/5992c673-e493-48b1-bb63-9b82a4c31876';
  assert.deepEqual(await lever.fetch({ url: u }, ctx(httpErr(404))), { text: '', closed: true });
  await assert.rejects(lever.fetch({ url: u }, ctx(httpErr(403))), /403/);
});

test('smartrecruiters: slug+id from the url, fixed section order, unknown sections kept', async () => {
  const u = 'https://jobs.smartrecruiters.com/Nagarro1/743999907675953-senior-engineer-devops';
  assert.ok(sr.matches({ url: u }));
  assert.ok(sr.matches({ url: u + '?oga=true' }));
  assert.ok(!sr.matches({ url: 'https://jobs.smartrecruiters.com/Nagarro1' }));
  assert.ok(!sr.matches({ url: 'https://jobs.smartrecruiters.com/Nagarro1/senior-engineer-devops' }));
  assert.ok(!sr.matches({ url: 'https://careers.acme.com/1234-dev' }));
  const c = ctx(fxJson('smartrecruiters-posting.json'));
  const r = await sr.fetch({ url: u }, c);
  assert.equal(c.calls[0], 'https://api.smartrecruiters.com/v1/companies/Nagarro1/postings/743999907675953');
  // job description first, company blurb last, the empty section dropped
  assert.match(r.text, /^Senior Engineer, DevOps\n+Job Description\nOwn the delivery pipeline\.\n+- Terraform\n- Kubernetes/);
  assert.match(r.text, /Qualifications\n- 5\+ years in DevOps/);  // entity-escaped markup decoded
  assert.match(r.text, /Company Description\nWe are Nagarro\./);   // marketing blurb last of the known
  assert.match(r.text, /Benefits\nHybrid, Mumbai\.$/);            // section outside ORDER kept, not dropped
  assert.doesNotMatch(r.text, /Additional Information|Videos To Watch|<p>|&lt;/);
});

test('smartrecruiters: 404 or active:false is closed, no sections gives null, other errors propagate', async () => {
  const u = 'https://jobs.smartrecruiters.com/Nagarro1/743999907675953-senior-engineer-devops';
  assert.deepEqual(await sr.fetch({ url: u }, ctx(httpErr(404))), { text: '', closed: true });
  // The posting page still answers 200 for an unpublished posting, so `active` is
  // the only closure signal there is.
  const gone = fxJson('smartrecruiters-posting.json');
  gone.active = false;
  assert.deepEqual(await sr.fetch({ url: u }, ctx(gone)), { text: '', closed: true });
  assert.equal(await sr.fetch({ url: u }, ctx({ id: '1', name: 'Dev' })), null);
  await assert.rejects(sr.fetch({ url: u }, ctx(httpErr(403))), /403/);
});

test('cars24: id from query, header + decoded JD; status 0 is closed', async () => {
  const u = 'https://careers.cars24.com/builder-conversion/?id=a6a67542abc84f';
  assert.ok(cars24.matches({ url: u }));
  assert.ok(!cars24.matches({ url: 'https://careers.cars24.com/' }));
  const c = ctx(fxJson('cars24-job.json'));
  const r = await cars24.fetch({ url: u }, c);
  assert.equal(c.calls[0], 'https://api.cars24.com/gw/plt/bffsvc/api/jobs/a6a67542abc84f');
  assert.match(r.text, /^Builder - Conversion\nDepartment: Conversion\nEmployment type: Permanent\nExperience: 1-4 Years\nLocations: Gurgaon, Bangalore/);
  assert.match(r.text, /Own a pipeline of leads & drive conversion\./);
  assert.doesNotMatch(r.text, /&lt;|<p>/);
  assert.deepEqual(await cars24.fetch({ url: u }, ctx({ status: 0, message: 'Job was not Found' })), { text: '', closed: true });
});

test('amazon: keeps Description/Qualifications, drops nav, sidebar, script and trailing null', async () => {
  const u = 'https://www.amazon.jobs/en/jobs/10559372/software-engineer-ii?x=1';
  assert.ok(amazon.matches({ url: u }));
  assert.ok(!amazon.matches({ url: 'https://www.amazon.jobs/en/search' }));
  assert.ok(amazon.matches({ url: 'https://www.amazon.jobs/en/jobs/SF260123206/customer-service-associate' }));  // SF-prefixed ids skipped the rule
  const c = ctx(fx('amazon-job.html'));
  const r = await amazon.fetch({ url: u, title: 'Software Engineer II' }, c);
  assert.equal(c.calls[0], 'https://www.amazon.jobs/en/jobs/10559372/software-engineer-ii');
  assert.match(r.text, /^Software Engineer II\n\nDescription\nBuild the associate experience platform\./);
  assert.match(r.text, /Basic Qualifications\n- 3\+ years/);
  assert.match(r.text, /Preferred Qualifications\n- Experience with LLMs$/);
  assert.doesNotMatch(r.text, /Skip to main content|Seattle|Job details|CXT|id="job-detail-body"/);
});

test('amazon: 404 or redirect-away is closed; a page without the body block gives null', async () => {
  const u = 'https://www.amazon.jobs/en/jobs/1/x';
  assert.equal((await amazon.fetch({ url: u }, ctx(httpErr(404)))).closed, true);
  assert.equal((await amazon.fetch({ url: u }, ctx(httpErr(302)))).closed, true);
  assert.equal(await amazon.fetch({ url: u }, ctx('<html>Loading</html>')), null);
});

test('pyjamahr: job_id + company_uuid from the query, the API the page calls, facts + JD; 404 or another id is closed', async () => {
  const d = ruleDetailer('pyjamahr');
  const u = 'https://app.pyjamahr.com/careers?company=Kuku%20FM&job_id=412216&company_uuid=8B92017E1E';
  assert.ok(d.matches({ url: u }));
  assert.ok(!d.matches({ url: 'https://app.pyjamahr.com/careers?company=Kuku%20FM&company_uuid=8B92017E1E' }));  // the board itself
  assert.ok(!d.matches({ url: 'https://evil.example/careers?job_id=1&company_uuid=8B92017E1E' }));
  const c = ctx(fxJson('pyjamahr-job.json'));
  const r = await d.fetch({ url: u }, c);
  assert.equal(c.calls[0], 'https://api.pyjamahr.com/api/career/jobs/412216/?company_uuid=8B92017E1E&is_careers_page=false');
  assert.equal(r.final, true);
  assert.match(r.text, /^iOS Developer\n\nLocation: Bengaluru, Karnataka, India \| Type: fulltime \| Workplace: on-site \| Experience: 3-6 years\n\nWe are looking for an iOS Developer/);
  assert.match(r.text, /Duties and Responsibilities:\n/);
  assert.doesNotMatch(r.text, /<p>|&nbsp;|refer@/);
  assert.deepEqual(await d.fetch({ url: u }, ctx(httpErr(404))), { text: '', closed: true });
  assert.deepEqual(await d.fetch({ url: u }, ctx({ ...fxJson('pyjamahr-job.json'), id: 1 })), { text: '', closed: true });
  assert.equal(await d.fetch({ url: u }, ctx({ detail: 'x' })), null);
});

test('oraclecloud: any tenant host, ById finder URL, sections combined', async () => {
  const u = 'https://fa-ewjt-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_2/job/11286';
  assert.ok(oracle.matches({ url: u }));
  // Requisition ids are not always numeric: a digits-only id skipped the detail
  // tier for whole tenants (Hexaware "BPL_004", EXL "EXL-LAM-1486325").
  assert.ok(oracle.matches({ url: u.replace('11286', 'BPL_004') }));
  assert.ok(oracle.matches({ url: u.replace('11286', 'EXL-LAM-1486325') }));
  assert.ok(!oracle.matches({ url: 'https://fa-ewjt-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_2' }));
  const c = ctx(fxJson('oracle-details.json'));
  const r = await oracle.fetch({ url: u }, c);
  assert.equal(c.calls[0], 'https://fa-ewjt-saasfaprod1.fa.ocs.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById%3BId%3D%2211286%22%2CsiteNumber%3DCX_2');
  assert.match(r.text, /^Senior Manager Data Center Hardware Support\n\nExciting new opportunity/);
  assert.match(r.text, /Manages teams doing hardware installation\./);
  assert.match(r.text, /Responsibilities\n\n?- Oversee data centre operations\n+- Resolve escalations/);
  assert.match(r.text, /Qualifications\n10\+ years experience/);
  assert.match(r.text, /Oracle is a global leader\.$/);
  assert.deepEqual(await oracle.fetch({ url: u }, ctx({ items: [], count: 0 })), { text: '', closed: true });
});

test('greenhouse: hosted board URL, unescapes content, appends pay range, 404 closed', async () => {
  const u = 'https://job-boards.greenhouse.io/anthropic/jobs/5436826008';
  assert.ok(greenhouse.matches({ url: u }));
  const c = ctx(fxJson('greenhouse-job.json'));
  const r = await greenhouse.fetch({ url: u }, c);
  assert.equal(c.calls[0], 'https://boards-api.greenhouse.io/v1/boards/anthropic/jobs/5436826008?pay_transparency=true');
  assert.match(r.text, /^Controls Specialist, Security GRC\n\n### About the team\nWe build safe & reliable AI\./);
  assert.match(r.text, /Responsibilities\n+- Run control testing/);
  assert.match(r.text, /Annual Salary: 270,000 - 345,000 USD$/);
  assert.doesNotMatch(r.text, /&lt;|&amp;|<div/);
  assert.equal((await greenhouse.fetch({ url: u }, ctx(httpErr(404)))).closed, true);
});

test('greenhouse: company-hosted gh_jid needs a derivable board', () => {
  assert.deepEqual(ghTarget({ url: 'https://boards.greenhouse.io/figma/jobs/5426468004?gh_jid=5426468004' }), { board: 'figma', id: '5426468004' });
  assert.deepEqual(ghTarget({ url: 'https://coreweave.com/careers/job?4716526006&board=coreweave&gh_jid=4716526006' }), { board: 'coreweave', id: '4716526006' });
  // board from providers.json by company name
  assert.deepEqual(ghTarget({ url: 'https://stripe.com/jobs/search?gh_jid=7983725', company: 'Stripe' }), { board: 'stripe', id: '7983725' });
  assert.equal(ghTarget({ url: 'https://example.com/jobs?gh_jid=1', company: 'Nobody Inc' }), null);
  assert.equal(ghTarget({ url: 'https://example.com/jobs?gh_jid=abc&board=x' }), null);
});
