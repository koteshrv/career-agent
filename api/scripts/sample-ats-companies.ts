import fs from 'fs';
import { Client } from 'pg';
import { extractDomainFromUrl, isAtsOrAggregatorHost } from '../src/logos';

const DATABASE_URL = process.env.DATABASE_URL || 'postgres://careeragent:REMOVED@127.0.0.1:5432/careeragent';

async function main() {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();

  console.log('Fetching companies with >= 3 active jobs...');
  const compRes = await client.query<{ company_key: string; job_count: number }>(`
    SELECT lower(trim(company)) AS company_key, count(*)::int AS job_count
    FROM jobs
    WHERE status = 'active' AND is_flagged = false
    GROUP BY lower(trim(company))
    HAVING count(*) >= 3
  `);
  console.log(`Total eligible companies (>=3 jobs): ${compRes.rows.length}`);

  // Fetch already existing company_domains so we don't pick already resolved ones
  const domainRes = await client.query<{ company_key: string }>(`SELECT company_key FROM company_domains`);
  const knownDomains = new Set(domainRes.rows.map(r => r.company_key));
  console.log(`Existing company_domains count: ${knownDomains.size}`);

  // Shuffle companies with pseudo-random seed to sample ATS-only
  const allCompanies = compRes.rows.filter(c => !knownDomains.has(c.company_key));
  // Deterministic PRNG (Mulberry32) for reproducible 200 sample
  let seed = 133742;
  function random() {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  // Fisher-Yates shuffle
  for (let i = allCompanies.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [allCompanies[i], allCompanies[j]] = [allCompanies[j], allCompanies[i]];
  }

  console.log(`Screening shuffled companies for ATS-only URLs...`);
  const atsOnlyCompanies: Array<{
    company_key: string;
    job_count: number;
    sample_urls: string[];
    sample_apply_urls: string[];
    ats_providers: string[];
  }> = [];

  let scanned = 0;
  for (const comp of allCompanies) {
    scanned++;
    const jobsRes = await client.query<{
      url: string;
      apply_url: string | null;
      ats_provider: string | null;
    }>(`
      SELECT url, apply_url, ats_provider
      FROM jobs
      WHERE lower(trim(company)) = $1 AND status = 'active' AND is_flagged = false
      ORDER BY posted_at DESC NULLS LAST, created_at DESC
      LIMIT 10
    `, [comp.company_key]);

    const jobs = jobsRes.rows;
    if (jobs.length === 0) continue;

    // Check if any job has a non-ATS domain in url or apply_url
    let hasNonAtsDomain = false;
    for (const j of jobs) {
      if (j.url && extractDomainFromUrl(j.url)) {
        hasNonAtsDomain = true;
        break;
      }
      if (j.apply_url && extractDomainFromUrl(j.apply_url)) {
        hasNonAtsDomain = true;
        break;
      }
    }

    if (!hasNonAtsDomain) {
      atsOnlyCompanies.push({
        company_key: comp.company_key,
        job_count: comp.job_count,
        sample_urls: jobs.map(j => j.url).filter(Boolean).slice(0, 3),
        sample_apply_urls: jobs.map(j => j.apply_url).filter(Boolean).slice(0, 3) as string[],
        ats_providers: [...new Set(jobs.map(j => j.ats_provider).filter(Boolean) as string[])],
      });
      if (atsOnlyCompanies.length >= 200) {
        break;
      }
    }

    if (scanned % 100 === 0) {
      process.stdout.write(`Scanned ${scanned} companies, found ${atsOnlyCompanies.length} ATS-only...\r`);
    }
  }

  console.log(`\nFound ${atsOnlyCompanies.length} ATS-only companies after scanning ${scanned} companies.`);
  
  // Save sample to disk
  fs.mkdirSync('./scratch', { recursive: true });
  fs.writeFileSync('./scratch/ats-sample-200.json', JSON.stringify(atsOnlyCompanies, null, 2));
  console.log('Saved sample of 200 ATS-only companies to ./scratch/ats-sample-200.json');

  await client.end();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
