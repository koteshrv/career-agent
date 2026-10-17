// Avature tenants vary in link shape and location markup. Macquarie uses the
// query form `JobDetail?jobId=N` and labels location with an icon's alt text;
// both returned nothing before.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — avature (Macquarie-shaped tenant)');

const mod = await import(pathToFileURL(join(ROOT, 'providers/avature.mjs')).href);
const parse = mod.parseArticles || mod.default?.parseArticles;

const html = `
<article class="article article--result clearfix">
  <div class="article__header"><h3><a class="link"
    href="https://recruitment.example.com/en_US/careers/JobDetail?jobId=24638"> Lawyer </a></h3></div>
  <div class="article__content__details">
    <div class="article__details__data"><p class="icon">ID</p><p> 24638 </p></div>
    <div class="article__details__data">
      <img class="icon" src="/x.svg" alt="Office Location:" /><p> Gurugram Office </p></div>
  </div>
</article>`;

if (typeof parse !== 'function') {
  fail('parseArticles is not exported — adjust this test to the module shape');
} else {
  const rows = parse(html, 'https://recruitment.example.com');
  if (rows.length === 1) pass('query-form JobDetail link is picked up');
  else fail(`expected 1 job, got ${rows.length}`);
  if (rows[0]?.id === '24638') pass('job id comes from jobId=');
  else fail(`expected id 24638, got ${rows[0]?.id}`);
  if (rows[0]?.location === 'Gurugram Office') pass('location read from the alt-labelled field');
  else fail(`expected 'Gurugram Office', got ${JSON.stringify(rows[0]?.location)}`);
}
