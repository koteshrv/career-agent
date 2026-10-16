import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — csod');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/csod.mjs')).href);
  const provider = mod.default;
  if (provider.id === 'csod') pass('csod.id is "csod"'); else fail('wrong provider id');
  const url = 'https://msc.csod.com/ux/ats/careersite/4/home?c=msc';
  if (provider.detect({ name: 'X', api: url })?.url === url) pass('detects *.csod.com careersite URL'); else fail('detect failed');
  for (const bad of ['http://msc.csod.com/ux/ats/careersite/4/home', 'https://evil.example/x.csod.com/ux/ats/careersite/4/home', 'https://msc.csod.com/other', null]) {
    if (provider.detect({ name: 'X', api: bad }) === null) pass(`rejects ${String(bad)}`); else fail(`accepted ${String(bad)}`);
  }
  const cfg = mod.resolveConfig({ api: url });
  if (cfg.siteId === 4 && cfg.corpName === 'msc' && cfg.searchApi === 'https://msc.csod.com/services/x/career-site/v1/search') pass('resolves site id, corp name and search API'); else fail(`resolveConfig ${JSON.stringify(cfg)}`);
  if (mod.extractToken('x {"token":"eyJ.a-b_c.d"} y') === 'eyJ.a-b_c.d' && mod.extractToken('nothing') === '') pass('extracts the anonymous token'); else fail('token extraction failed');
  if (mod.cookieHeaderFrom(['a=1; Path=/; HttpOnly', 'b=2; Secure', 'a=3', 'junk']) === 'a=3; b=2') pass('builds Cookie header (last wins, attributes dropped)'); else fail('cookie header wrong');
  if (mod.parseCsodDate('7/3/2026') === Date.UTC(2026, 6, 3) && mod.parseCsodDate('2/30/2026') === undefined && mod.parseCsodDate('x') === undefined) pass('parses M/D/YYYY, rejects impossible dates'); else fail('date parsing failed');

  const json = { data: { totalCount: 3, requisitions: [
    { requisitionId: 4509, displayJobTitle: 'R&amp;D <b>Engineer</b>', postingEffectiveDate: '10/12/2026', locations: [{ city: 'Houston', country: 'US' }, { city: 'Houston', country: 'US' }, { city: 'Pune', country: 'IN' }] },
    { requisitionId: 4510, displayJobTitle: '' },
    { displayJobTitle: 'No id' },
  ] } };
  const rows = mod.parseRequisitions(json, cfg);
  if (rows.length === 1 && rows[0].title === 'R&D Engineer' && rows[0].location === 'Houston, US / Pune, IN') pass('parses requisitions, decodes title, dedups locations'); else fail(`parseRequisitions ${JSON.stringify(rows)}`);
  if (rows[0].url === 'https://msc.csod.com/ux/ats/careersite/4/home/requisition/4509?c=msc') pass('builds requisition URL'); else fail('requisition url wrong');

  // fetch(): bootstrap (token + cookie) then a single search page.
  const calls = [];
  const ctx = {
    sleep: async () => {},
    fetchResponse: async () => ({ headers: { getSetCookie: () => ['sid=abc; Path=/'] }, text: async () => '{"token":"tok123"}' }),
    fetchJson: async (u, o) => { calls.push([u, o]); return json; },
  };
  const jobs = await provider.fetch({ name: 'MSC', api: url }, ctx);
  const sent = calls[0]?.[1];
  if (jobs.length === 1 && sent?.headers.authorization === 'Bearer tok123' && sent.headers.cookie === 'sid=abc' && sent.redirect === 'error' && JSON.parse(sent.body).careerSiteId === 4) pass('fetch replays token + cookie and POSTs the site id'); else fail(`fetch failed ${JSON.stringify(calls)}`);
  let threw = false;
  try { await provider.fetch({ name: 'X', api: url }, { ...ctx, fetchResponse: async () => ({ headers: {}, text: async () => 'no token' }) }); } catch (e) { threw = /no anonymous token/.test(e.message); }
  if (threw) pass('missing token throws descriptively'); else fail('missing token did not throw');
} catch (e) {
  fail(`csod test crashed: ${e.stack || e.message}`);
}
