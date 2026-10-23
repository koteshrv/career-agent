import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — join');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/join.mjs')).href);
  const p = mod.default;
  if (p.id === 'join') pass('id is "join"'); else fail('wrong id');

  if (mod.extractSlug('https://join.com/companies/hotelcard') === 'hotelcard') pass('extracts slug'); else fail('slug');
  if (mod.extractSlug('https://evil.com/companies/hotelcard') === null && mod.extractSlug('nope') === null) pass('rejects other hosts / junk'); else fail('slug bypass');
  if (p.detect({ careers_url: 'https://join.com/companies/x' }) && p.detect({ careers_url: 'https://join.com/jobs/1' }) === null) pass('detect gates on /companies/<slug>'); else fail('detect');

  const page = (state) => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { initialState: state } } })}</script></html>`;
  const pages = [
    page({ company: { domain: 'acme' }, jobs: { items: [{ title: 'Dev', idParam: '1-dev', city: { cityName: 'Zürich' } }], pagination: { pageCount: 2 } } }),
    page({ company: { domain: 'acme' }, jobs: { items: [{ title: 'Ops', idParam: '2-ops' }], pagination: { pageCount: 2 } } }),
  ];
  const urls = [];
  const jobs = await p.fetch({ name: 'Acme', careers_url: 'https://join.com/companies/acme' }, { fetchText: async (u) => { urls.push(u); return pages[urls.length - 1]; } });
  if (jobs.length === 2 && jobs[0].url === 'https://join.com/companies/acme/jobs/1-dev' && jobs[0].location === 'Zürich') pass('paginates and maps jobs'); else fail(JSON.stringify(jobs));
  if (urls[1] === 'https://join.com/companies/acme?page=2') pass('page 2 url'); else fail(urls.join());
  try { await p.fetch({ name: 'A', careers_url: 'https://join.com/companies/a' }, { fetchText: async () => '<html></html>' }); fail('should throw without __NEXT_DATA__'); }
  catch { pass('throws when __NEXT_DATA__ missing'); }

  const now = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { pageData: {
    company: { domain: 'acme' }, jobs: { items: [{ title: 'Dev', idParam: '1-dev', city: { cityName: 'Pune', countryName: 'India' } }], pagination: { pageCount: 1 } } } } } })}</script></html>`;
  const nowJobs = await p.fetch({ name: 'Acme', careers_url: 'https://join.com/companies/acme' }, { fetchText: async () => now });
  if (nowJobs.length === 1 && nowJobs[0].location === 'Pune, India') pass('reads the pageData layout, city + country'); else fail(JSON.stringify(nowJobs));
} catch (e) { fail(`join tests crashed: ${e.message}`); }
