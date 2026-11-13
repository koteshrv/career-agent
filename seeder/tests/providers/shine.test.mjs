import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import shine, {
  isAllowedByRobots,
  parseSitemapIndex,
  parseJobSitemap,
  extractJobPosting,
} from '../../sources/providers/shine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../fixtures/shine');

const sitemapIndexXml = fs.readFileSync(path.join(FIXTURES_DIR, 'sitemap-index.xml'), 'utf8');
const jobSitemapXml = fs.readFileSync(path.join(FIXTURES_DIR, 'job-sitemap.xml'), 'utf8');
const jobDetailHtml = fs.readFileSync(path.join(FIXTURES_DIR, 'job-detail.html'), 'utf8');

test('shine: id and detect', () => {
  assert.equal(shine.id, 'shine');
  assert.deepEqual(shine.detect({ provider: 'shine' }), { url: 'https://www.shine.com' });
  assert.deepEqual(shine.detect({ careers_url: 'https://www.shine.com/job-search/all-jobs' }), { url: 'https://www.shine.com' });
  assert.deepEqual(shine.detect({ url: 'https://shine.com' }), { url: 'https://www.shine.com' });
  assert.equal(shine.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(shine.detect(null), null);
});

test('shine: isAllowedByRobots strictly enforces robots.txt rules', () => {
  // Allowed posting URLs
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/software-engineer/google/20073118'), true);
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/sr-test-engineer/yash/20073101'), true);
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/lead-architect/infosys/19988791'), true);
  assert.equal(isAllowedByRobots('https://www.shine.com/myshine/login/'), true);

  // Disallowed /jobs/1* pattern (titles starting with 1 or legacy 1* IDs)
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/1st-line-noc-engineer/remote-quest/19992037'), false);
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/1-linux-admin-india/objectwin/19990388'), false);
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/1000123'), false);

  // Disallowed /jobs/9* pattern (titles starting with 9 or legacy 9* IDs)
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/9-dots-designer/studio/19992038'), false);
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/999123'), false);

  // Disallowed /jobs/jobs/ loop
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/jobs/developer/company/12345'), false);

  // Disallowed /api/*
  assert.equal(isAllowedByRobots('https://www.shine.com/api/v1/jobs'), false);

  // Disallowed query parameters & other paths
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/dev/comp/123?type=amp'), false);
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/dev/comp/123/disclaimer'), false);
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/dev/comp/123?rect=385010'), false);
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/dev/comp/123?vendorid=99'), false);
  assert.equal(isAllowedByRobots('https://www.shine.com/jobs/dev/comp/123?akamai_redirect=1'), false);
  assert.equal(isAllowedByRobots('https://www.shine.com/myshine/dashboard'), false);
  assert.equal(isAllowedByRobots('https://www.shine.com/course/full-stack'), false);

  // Foreign domain or invalid
  assert.equal(isAllowedByRobots('https://example.com/jobs/dev/comp/123'), false);
  assert.equal(isAllowedByRobots(''), false);
  assert.equal(isAllowedByRobots(null), false);
});

test('shine: parseSitemapIndex filters and orders all_jd sitemaps newest first', () => {
  const sitemaps = parseSitemapIndex(sitemapIndexXml);
  assert.deepEqual(sitemaps, [
    'https://www.shine.com/sitemaps/all_jd_20_sitemap.xml',
    'https://www.shine.com/sitemaps/all_jd_2_sitemap.xml',
    'https://www.shine.com/sitemaps/all_jd_1_sitemap.xml',
    'https://www.shine.com/sitemaps/all_jd_sitemap.xml',
  ]);
  // Non-job sitemaps (blog_sitemap.xml) are excluded
  assert.equal(sitemaps.some(s => s.includes('blog')), false);
  assert.deepEqual(parseSitemapIndex(''), []);
  assert.deepEqual(parseSitemapIndex(null), []);
});

test('shine: parseJobSitemap excludes robots-disallowed URLs and sorts newest first', () => {
  const items = parseJobSitemap(jobSitemapXml);
  assert.equal(items.length, 3);
  // Expected order: 20:35:05, 20:35:03, 10:00:00
  assert.equal(items[0].loc, 'https://www.shine.com/jobs/senior-customer-success-manager/remote-quest-jobs/20073118');
  assert.equal(items[1].loc, 'https://www.shine.com/jobs/lead-javascript-automation-test-engineer/epam-systems-inc/20073114');
  assert.equal(items[2].loc, 'https://www.shine.com/jobs/junior-qa-tester/tech-corp/20073001');

  // Verify disallowed URLs were excluded:
  const urls = items.map(i => i.loc);
  assert.equal(urls.some(u => u.includes('1st-line-noc')), false);
  assert.equal(urls.some(u => u.includes('9-dots')), false);
  assert.equal(urls.some(u => u.includes('/jobs/jobs/')), false);
  assert.equal(urls.some(u => u.includes('type=amp')), false);
});

test('shine: extractJobPosting extracts schema.org JobPosting JSON-LD', () => {
  const job = extractJobPosting(jobDetailHtml, 'https://www.shine.com/jobs/senior-customer-success-manager/remote-quest-jobs/20073118');
  assert.ok(job);
  assert.equal(job.title, 'Senior Customer Success Manager');
  assert.equal(job.company, 'Remote Quest Jobs');
  assert.equal(job.location, 'Bengaluru, Karnataka, IN');
  assert.equal(job.postedAt, Date.parse('2026-11-13T20:35:07+05:30'));
  assert.ok(job.description.includes('experienced Senior Customer Success Manager'));

  // Invalid or missing html returns null
  assert.equal(extractJobPosting('<html><body>No JSON-LD</body></html>', 'https://www.shine.com/jobs/test'), null);
  assert.equal(extractJobPosting('', 'https://www.shine.com/jobs/test'), null);
  assert.equal(extractJobPosting(null, 'https://www.shine.com/jobs/test'), null);
});

test('shine: fetch walks sitemaps, obeys crawl delay, limits to budget, handles failures', async () => {
  const sleptMs = [];
  const fetchedUrls = [];

  const mockCtx = {
    sleep: async (ms) => {
      sleptMs.push(ms);
    },
    fetchText: async (url) => {
      fetchedUrls.push(url);
      if (url === 'https://www.shine.com/index-all-sitemap.xml') {
        return sitemapIndexXml;
      }
      if (url.includes('sitemap.xml')) {
        return jobSitemapXml;
      }
      if (url.includes('20073118')) {
        return jobDetailHtml;
      }
      if (url.includes('20073114')) {
        return `<html><head><script type="application/ld+json">
          {"@type":"JobPosting","title":"Lead Automation Engineer","hiringOrganization":{"name":"EPAM"}}
        </script></head><body></body></html>`;
      }
      // Simulate transient failure for third URL
      throw new Error('Network error');
    },
  };

  const jobs = await shine.fetch({ provider: 'shine', max_jobs: 2 }, mockCtx);

  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].title, 'Senior Customer Success Manager');
  assert.equal(jobs[0].company, 'Remote Quest Jobs');
  assert.equal(jobs[1].title, 'Lead Automation Engineer');
  assert.equal(jobs[1].company, 'EPAM');

  // Verify crawl delay: slept 3000ms between detail requests
  assert.ok(sleptMs.length >= 1);
  assert.equal(sleptMs[0], 3000);
});
