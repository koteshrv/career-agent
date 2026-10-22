// tests/providers/lever.test.mjs — Lever postings: the description joins the intro, lists and closing text.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — lever');

try {
  const lever = (await import(pathToFileURL(join(ROOT, 'providers/lever.mjs')).href)).default;
  const posting = {
    text: 'Backend Engineer', hostedUrl: 'https://jobs.lever.co/acme/1', categories: { location: 'Pune' },
    descriptionPlain: '', description: '<p>We build payments.</p>',
    lists: [{ text: 'What you will do', content: '<li>Own the ledger</li>' }, { text: 'Empty', content: '' }],
    additionalPlain: 'Equal opportunity employer.',
  };
  const ctx = { fetchJson: async () => [posting] };
  const [job] = await lever.fetch({ name: 'Acme', api: 'https://api.lever.co/v0/postings/acme' }, ctx);
  const want = 'We build payments.\n\n### What you will do\n- Own the ledger\n\nEqual opportunity employer.';
  if (job.description === want) pass('lever description = HTML intro (descriptionPlain empty) + lists + additional');
  else fail(`lever description was ${JSON.stringify(job.description)}`);
} catch (e) {
  fail(`lever tests threw: ${e.message}`);
}
