import test from 'node:test';
import assert from 'node:assert/strict';
import him, { mapHimalayasIndia } from '../../sources/providers/himalayas-india.mjs';
import jgeo from '../../sources/providers/jobicy-geo.mjs';
import wwrc from '../../sources/providers/weworkremotely-categories.mjs';

const hj = (slug, over = {}) => ({ title: slug, companyName: 'Acme', locationRestrictions: [], timezoneRestrictions: [], applicationLink: `https://himalayas.app/companies/acme/jobs/${slug}`, ...over });

test('himalayas-india: empty restrictions -> Worldwide; timezone lists without IST are dropped', () => {
  const r = mapHimalayasIndia({ jobs: [hj('a'), hj('b', { locationRestrictions: ['India'], timezoneRestrictions: [5.5] }), hj('c', { timezoneRestrictions: [-8, -7] })] });
  assert.deepEqual(r.map(j => [j.title, j.location]), [['a', 'Worldwide'], ['b', 'India']]);
});

test('himalayas-india: pages until an empty page', async () => {
  const urls = [];
  const pages = [{ jobs: [hj('a')] }, { jobs: [hj('a'), hj('b')] }, { jobs: [] }];
  const ctx = { fetchJson: async u => { urls.push(u); return pages[urls.length - 1]; } };
  assert.equal((await him.fetch({ max_pages: 9 }, ctx)).length, 2);
  assert.match(urls[1], /search\?country=India&sort=recent&page=2$/);
});

test('jobicy-geo: dedupes across geos and drops country-only rows', async () => {
  const row = (id, geo) => ({ jobTitle: `T${id}`, url: `https://jobicy.com/jobs/${id}`, companyName: 'X', jobGeo: geo });
  const ctx = { fetchJson: async u => ({ jobs: u.includes('anywhere') ? [row(1, 'Anywhere')] : [row(1, 'Anywhere'), row(2, 'APAC'), row(3, 'Singapore')] }) };
  assert.deepEqual((await jgeo.fetch({}, ctx)).map(j => j.title), ['T1', 'T2']);
});

test('weworkremotely-categories: dedupes by link', async () => {
  const item = n => `<item><title>Co: Role${n}</title><link>https://weworkremotely.com/remote-jobs/co-${n}</link><region>Anywhere in the World</region></item>`;
  const feeds = [`<rss>${item(1)}${item(2)}</rss>`, `<rss>${item(2)}${item(3)}</rss>`];
  let i = 0;
  const out = await wwrc.fetch({ categories: ['a', 'b'] }, { fetchText: async () => feeds[i++] });
  assert.equal(out.length, 3);
});
