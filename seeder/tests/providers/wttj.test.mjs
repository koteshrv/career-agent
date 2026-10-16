// tests/providers/wttj.test.mjs — fixture-only tests for the Welcome to the Jungle (Algolia) provider.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — wttj');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/wttj.mjs')).href);
  const { normalizeWttjHit, parseEnvPayload } = mod;
  const eq = (name, got, want) => JSON.stringify(got) === JSON.stringify(want)
    ? pass(name) : fail(`${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);

  eq('parseEnvPayload', parseEnvPayload('window.env = {"PUBLIC_ALGOLIA_APPLICATION_ID":"CSEKHVMS53","PUBLIC_ALGOLIA_API_KEY_CLIENT":"4bd8f6215d0cc52b26430765769e65a0"}'),
    { appId: 'CSEKHVMS53', apiKey: '4bd8f6215d0cc52b26430765769e65a0' });

  const job = normalizeWttjHit({
    name: 'Data Engineer', slug: 'data-engineer_paris_X1', organization: { name: 'Acme', slug: 'acme' },
    offices: [{ city: 'Paris', country: 'France' }], remote: 'fulltime', published_at_timestamp: 1791970690,
    summary: 'Build pipelines.', key_missions: ['Own ETL', 'Mentor juniors'],
    salary_yearly_minimum: 60000, salary_maximum: 70000, salary_period: 'yearly', salary_currency: 'eur',
  });
  eq('hit → job with inline description', job, {
    title: 'Data Engineer', url: 'https://www.welcometothejungle.com/en/companies/acme/jobs/data-engineer_paris_X1',
    company: 'Acme', location: 'Paris, France, Remote', description: 'Build pipelines.\n- Own ETL\n- Mentor juniors',
    postedAt: 1791970690000, salary: { min: 60000, max: 70000, currency: 'EUR' },
  });
  eq('hit without summary has no description key', 'description' in normalizeWttjHit({ name: 'X', slug: 's', organization: { name: 'O', slug: 'o' } }), false);
  eq('unsafe slug dropped', normalizeWttjHit({ name: 'X', slug: '../x', organization: { name: 'O', slug: 'o' } }), null);

  let threw = false;
  try { await mod.default.fetch({ name: 'WTTJ' }, {}); } catch { threw = true; }
  eq('fetch without wttj.queries throws', threw, true);
} catch (err) {
  fail(`wttj tests crashed: ${err.stack || err.message}`);
}
