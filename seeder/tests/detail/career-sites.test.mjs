// Career-site platform detailers: SuccessFactors CSB, Phenom, Radancy, Eightfold PCSX
// (+ Oracle's `final` answer). Fixtures are trimmed captures of real tenant
// responses with e-mail addresses replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sf, { parseCsbPage } from '../../sources/detail/successfactors.mjs';
import phenom, { parsePhenomPage } from '../../sources/detail/phenom.mjs';
import radancy, { parseTalentBrewPage } from '../../sources/detail/radancy.mjs';
import eightfold, { parsePositionDetails } from '../../sources/detail/eightfold.mjs';
import oracle from '../../sources/detail/oraclecloud.mjs';
import { innerHtmlAll, jsonAfter, jsonLdJobPosting } from '../../sources/detail/_platform.mjs';

const fx = n => readFileSync(new URL(`../fixtures/detail/${n}`, import.meta.url), 'utf8');
const httpErr = status => Object.assign(new Error(`HTTP ${status}`), { status });
const ctx = reply => ({ calls: [], sleep: async () => {},
  fetchText(u, o) { this.calls.push({ u, o }); if (reply instanceof Error) throw reply; return reply; },
  fetchJson(u, o) { this.calls.push({ u, o }); if (reply instanceof Error) throw reply; return reply; } });
const noMarkup = t => assert.doesNotMatch(t, /<\/?[a-z]+[ >]|&lt;|&amp;|&nbsp;/);

test('_platform: balanced inner html, JSON after a marker, JSON-LD JobPosting', () => {
  assert.deepEqual(innerHtmlAll('<div class="a"><div>x</div>y</div><p class="a">z</p>', /class="a"/), ['<div>x</div>y', 'z']);
  assert.deepEqual(innerHtmlAll('<div class="a">unclosed', /class="a"/), []);
  assert.deepEqual(innerHtmlAll('<p>text class="a" here</p>', /class="a"/), []);  // not inside a tag
  assert.deepEqual(jsonAfter('x = {"a":"}{\\"","b":{"c":1}}; y', 'x = '), { a: '}{"', b: { c: 1 } });
  assert.equal(jsonAfter('x = {"a":', 'x = '), null);
  const ld = o => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
  assert.equal(jsonLdJobPosting(ld({ '@type': 'WebPage' }) + ld({ '@graph': [{ '@type': 'JobPosting', title: 'T' }] })).title, 'T');
  assert.equal(jsonLdJobPosting('<script type="application/ld+json">{bad</script>'), null);
});

test('successfactors: URL shapes across CSB tenants', () => {
  for (const u of ['https://careers.hcltech.com/job/AI-Developer-II/135827-en_US',
                   'https://careers.ey.com/ey/job/Chennai-Senior-TN-600032/1434300833/',
                   'https://careers.capgemini.com/job/Aguascalientes-Java/1388582233/?feedId=388633&utm_source=CareerSite',
                   'https://southasiacareers.deloitte.com/job/Hyderabad-Manager/59243744/',
                   'https://jobs.volkswagen-group.com/VW_Infotainment/job/Bochum-Student/1430117133/',
                   'https://jobs.bmwgroup.com/job/Praktikant-Treasury/194424-de_DE']) assert.ok(sf.matches({ url: u }), u);
  assert.ok(!sf.matches({ url: 'https://careers.hcltech.com/search/?q=java' }));
  assert.ok(!sf.matches({ url: 'https://careers.hcltech.com/job/AI-Developer-II' }));
  assert.ok(!sf.matches({ url: 'http://careers.hcltech.com/job/AI-Developer-II/135827-en_US' }));
  assert.ok(!sf.matches({ url: 'https://evil.example/job/AI-Developer-II/135827-en_US' }));
});

test('successfactors: unify layout keeps the whole job column (the JD is outside itemprop), drops apply menus', () => {
  const r = parseCsbPage(fx('successfactors-unify.html'));
  assert.match(r.text, /Job Title: ACCOUNT QUALITY MANAGER L1/);
  assert.match(r.text, /Wipro Limited \(NYSE: WIT/);
  assert.match(r.text, /The purpose of the role is to provide assurance on the quality of deployment/);
  assert.doesNotMatch(r.text, /Start applying with LinkedIn|Please wait|Apply Now|Similar jobs/);
  noMarkup(r.text);
});

test('successfactors: classic layout reads itemprop title + description; filled notice is closed', async () => {
  const r = parseCsbPage(fx('successfactors-classic.html'), 'ignored');
  assert.match(r.text, /^Mainframe Vantage Programmer - ONSITE 4 Days\n\nReq ID: \d+\nNTT DATA strives/);
  noMarkup(r.text);
  assert.deepEqual(parseCsbPage(fx('successfactors-filled.html')), { text: '', closed: true });
  assert.equal(parseCsbPage('<html><body>Loading...</body></html>'), null);
  const u = 'https://careers-inc.nttdata.com/job/Addison-Mainframe/1413524200/';
  const c = ctx(fx('successfactors-classic.html'));
  assert.ok((await sf.fetch({ url: u }, c)).text.length > 3000);
  assert.equal(c.calls[0].u, u);                    // the posting page itself
  assert.equal(c.calls[0].o.redirect, 'error');
  assert.match(c.calls[0].o.headers['user-agent'], /Chrome/);
  assert.deepEqual(await sf.fetch({ url: u }, ctx(httpErr(404))), { text: '', closed: true });
  await assert.rejects(sf.fetch({ url: u }, ctx(httpErr(403))), /403/);
});

test('phenom: URL shapes, embedded phApp.ddo jobDetail, 410/hits:0 closed', async () => {
  for (const u of ['https://careers.allianz.com/global/en/job/100029/Customer-Care-Advisor',
                   'https://careers.nttdata.com/global/en/job/1018d2e4d1e1cd0/Senior-Consultant',
                   'https://www.virtusa.com/careers/job-search/global/en/job/112775/Proposal-Executive',
                   'https://careers.mastercard.com/us/en/job/R-123/Engineer']) assert.ok(phenom.matches({ url: u }), u);
  assert.ok(!phenom.matches({ url: 'https://careers.allianz.com/global/en/search-results' }));
  assert.ok(!phenom.matches({ url: 'https://careers.acme.example/global/en/job/1/x' }));
  assert.ok(phenom.matches({ url: 'https://careers.acme.example/global/en/job/1/x', ats_provider: 'phenom' }));
  const r = parsePhenomPage(fx('phenom-job.html'));
  assert.equal(r.final, true);
  assert.match(r.text, /^Customer Care Advisor - Fluent Italian Speaker\n\nWhat you do\n\nOur Care Advisors support customers/);
  noMarkup(r.text);
  const gone = fx('phenom-job.html').replace(/"jobDetail":\{"status":200,"hits":1/, '"jobDetail":{"status":200,"hits":0');
  assert.deepEqual(parsePhenomPage(gone), { text: '', closed: true });
  assert.equal(parsePhenomPage('<html>no ddo</html>'), null);
  const u = 'https://careers.allianz.com/global/en/job/100029/Customer-Care-Advisor';
  assert.deepEqual(await phenom.fetch({ url: u }, ctx(httpErr(410))), { text: '', closed: true });
});

test('radancy: URL shape, JobPosting JSON-LD first, .ats-description fallback, 404 closed', async () => {
  assert.ok(radancy.matches({ url: 'https://jobs.citi.com/job/belfast/citi-developer/287/99108071456' }));
  assert.ok(radancy.matches({ url: 'https://search.jobs.barclays/job/london/engineering-lead/13015/101462770480' }));
  assert.ok(!radancy.matches({ url: 'https://jobs.citi.com/search-jobs/java' }));
  assert.ok(!radancy.matches({ url: 'https://jobs.citi.com/job/belfast/citi-developer' }));
  const r = parseTalentBrewPage(fx('radancy-job.html'));
  assert.match(r.text, /^Citi Developer Concierge – Application Support Technical Specialist - Assistant Vice President\n\nEngineer the future of global finance/);
  noMarkup(r.text);
  const noLd = fx('radancy-job.html').replace(/<script[\s\S]*?<\/script>/, '');
  assert.match(parseTalentBrewPage(noLd, 'Dev AVP').text, /^Dev AVP\n\n### Discover your future at Citi/);
  assert.equal(parseTalentBrewPage('<html></html>'), null);
  assert.deepEqual(await radancy.fetch({ url: 'https://jobs.citi.com/job/a/b/287/1' }, ctx(httpErr(404))), { text: '', closed: true });
});

test('eightfold: position_details on the branded host, domain from providers.json, 404 closed', async () => {
  const u = 'https://apply.careers.microsoft.com/careers/job/1970393556641091';
  assert.ok(eightfold.matches({ url: u }));
  assert.ok(eightfold.matches({ url: 'https://careers.qualcomm.com/careers/job/446704270279?hl=en' }));
  assert.ok(!eightfold.matches({ url: 'https://fractal.wd1.myworkdayjobs.com/Careers/job/1234' }));
  assert.ok(!eightfold.matches({ url: 'https://apply.careers.microsoft.com/careers?query=x' }));
  const c = ctx(JSON.parse(fx('eightfold-position.json')));
  const r = await eightfold.fetch({ url: u }, c);
  assert.equal(c.calls[0].u, 'https://apply.careers.microsoft.com/api/pcsx/position_details?position_id=1970393556641091&domain=microsoft.com&hl=en');
  assert.equal(c.calls[0].o.redirect, 'error');
  assert.equal(r.final, true);
  assert.match(r.text, /^Research Sciences INTERN\n\nOverview\nCome build community/);
  noMarkup(r.text);
  assert.deepEqual(await eightfold.fetch({ url: u }, ctx(httpErr(404))), { text: '', closed: true });
  assert.deepEqual(parsePositionDetails({ status: 404, error: { message: 'Position not found' }, data: {} }), { text: '', closed: true });
  assert.equal(parsePositionDetails({ status: 200, data: {} }), null);
  // An unlisted tenant host: no domain param, the API infers it from the host.
  const c2 = ctx(JSON.parse(fx('eightfold-position.json')));
  await eightfold.fetch({ url: 'https://jobs.acme.example/careers/job/42', ats_provider: 'eightfold' }, c2);
  assert.equal(c2.calls[0].u, 'https://jobs.acme.example/api/pcsx/position_details?position_id=42&hl=en');
});

test('oraclecloud: a title-only requisition is final, not null (no Playwright render for Kotak)', async () => {
  const u = 'https://hcbt.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/266903';
  const titleOnly = { items: [{ Title: 'Regional Service Quality Manager', ExternalDescriptionStr: '', ShortDescriptionStr: '' }] };
  assert.deepEqual(await oracle.fetch({ url: u }, ctx(titleOnly)), { text: '', final: true });
});
