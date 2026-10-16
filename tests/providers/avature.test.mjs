import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — avature');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/avature.mjs')).href);
  const provider = mod.default;
  if (provider.id === 'avature') pass('avature.id is "avature"'); else fail('wrong provider id');
  const api = 'https://synopsys.avature.net/careers/SearchJobs';
  if (provider.detect({ name: 'X', api })?.url === api) pass('detects *.avature.net'); else fail('detect failed');
  if (provider.detect({ name: 'X', careers_url: 'https://jobs.siemens.com/en_US/externaljobs/SearchJobs' }) === null) pass('branded domain needs explicit provider'); else fail('branded domain auto-claimed');

  const article = (n, id, title, extra = '') => `<article class="article article--result${extra}" id="article--${n}"><div class="article__header"><h3 class="article__header__text__title"><a class="link" href="https://synopsys.avature.net/careers/JobDetail/Some-Slug/${id}?businessTitle=x">
  ${title}
  </a></h3><div class="article__header__text__subtitle"><span class="list-item-jobId">Job ID ${id}</span><span class="list-item-posted">Posted 02-Sep-2026</span></div></div>
  <div class="article__footer"><a class="button" href="https://synopsys.avature.net/careers/Login?jobId=${id}">Apply</a></div></article>`;
  const page = (...a) => `<html>${a.join('\n')}</html>`;
  const parsed = mod.parseArticles(page(article(1, 18605, 'ZeBu Application Engineer'), article(2, 19126, 'R&amp;D Engineer', ' 2')), 'https://synopsys.avature.net');
  if (parsed.length === 2 && parsed[0].id === '18605' && parsed[0].title === 'ZeBu Application Engineer') pass('parses article--result blocks (incl. suffixed class)'); else fail(`parse failed ${JSON.stringify(parsed)}`);
  if (parsed[1].title === 'R&D Engineer') pass('decodes entities'); else fail('entity decode failed');
  if (parsed[0].postedAt === Date.UTC(2026, 8, 2)) pass('parses "Posted DD-Mon-YYYY"'); else fail(`postedAt ${parsed[0].postedAt}`);
  if (!parsed.some((p) => /Login/.test(p.url))) pass('apply button is not mistaken for the title link'); else fail('apply link leaked');

  // fetch(): 6 per page, stops on a short page, dedups by id.
  const six = (from) => page(...Array.from({ length: 6 }, (_, i) => article(i + 1, from + i, `Job ${from + i}`)));
  const calls = [];
  const ctx = { sleep: async () => {}, fetchText: async (u, o) => { calls.push([u, o]); if (u.endsWith('jobOffset=0')) return six(100); if (u.endsWith('jobOffset=6')) return page(article(1, 200, 'Last')); return page(); } };
  const jobs = await provider.fetch({ name: 'Synopsys', api }, ctx);
  if (jobs.length === 7 && calls.length === 2 && calls.every(([, o]) => o.redirect === 'error')) pass('paginates by jobOffset and stops on a short page'); else fail(`fetch failed ${jobs.length} ${JSON.stringify(calls.map((c) => c[0]))}`);

  // Branded tenants (Siemens) ignore jobOffset: page 1 repeats page 0 → heal to `offset`.
  const calls2 = [];
  const ctx2 = { sleep: async () => {}, fetchText: async (u) => { calls2.push(u); if (/[?&]jobOffset=/.test(u)) return six(100); if (u.endsWith('offset=6')) return six(300); return page(); } };
  const healed = await provider.fetch({ name: 'Siemens', api: 'https://jobs.siemens.com/en_US/externaljobs/SearchJobs', max_pages: 3 }, ctx2);
  if (healed.length === 12 && calls2.some((u) => u.endsWith('?offset=6'))) pass('self-heals to bare `offset` when jobOffset is inert'); else fail(`heal failed ${healed.length} ${JSON.stringify(calls2)}`);
} catch (e) {
  fail(`avature test crashed: ${e.stack || e.message}`);
}
