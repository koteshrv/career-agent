import fs from 'fs';
import { cleanDomain } from '../src/domainDiscovery';

// In this script we test ATS public endpoints for companies in our sample
// Supports:
// 1. Workable: extract account subdomain from url / redirect, query https://apply.workable.com/api/v1/accounts/{subdomain}
// 2. Recruitee: fetch https://{subdomain}.recruitee.com/ and extract non-ATS links
// 3. Personio: fetch https://{subdomain}.jobs.personio.(de|com)/ and extract impressum or company links
// 4. Teamtailor: fetch https://{subdomain}.teamtailor.com/ and extract company links

interface SampleCompany {
  company_key: string;
  job_count: number;
  sample_urls: string[];
  sample_apply_urls: string[];
  ats_providers: string[];
}

async function fetchWithTimeout(url: string, timeoutMs = 5000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'CareerAgent-DomainDiscovery/1.0 (+https://careeragent.fyi)',
        'Accept': 'text/html,application/json,*/*;q=0.8',
      },
    });
    return res;
  } finally {
    clearTimeout(t);
  }
}

async function discoverWorkable(sampleUrls: string[]): Promise<string | null> {
  for (const rawUrl of sampleUrls) {
    try {
      const parsed = new URL(rawUrl);
      if (!parsed.hostname.includes('workable.com')) continue;

      let subdomain: string | null = null;
      // Format 1: https://apply.workable.com/<account>/j/<id>
      const matchAccount = parsed.pathname.match(/^\/([a-zA-Z0-9_-]+)\/j\//);
      if (matchAccount && matchAccount[1] !== 'j') {
        subdomain = matchAccount[1];
      } else if (parsed.pathname.startsWith('/j/')) {
        // Format 2: short link https://apply.workable.com/j/<shortcode> -> follow 301
        try {
          const headRes = await fetch(rawUrl, {
            method: 'GET',
            redirect: 'manual',
            headers: { 'User-Agent': 'CareerAgent-DomainDiscovery/1.0' },
          });
          const loc = headRes.headers.get('location');
          if (loc) {
            const locMatch = loc.match(/^\/([a-zA-Z0-9_-]+)\/j\//);
            if (locMatch) subdomain = locMatch[1];
          }
        } catch {}
      }

      if (subdomain) {
        const apiUrl = `https://apply.workable.com/api/v1/accounts/${subdomain}`;
        const res = await fetchWithTimeout(apiUrl);
        if (res.status === 200) {
          const data: any = await res.json().catch(() => null);
          if (data && data.url) {
            const dom = cleanDomain(data.url);
            if (dom) return dom;
          }
        }
      }
    } catch {}
  }
  return null;
}

async function discoverRecruitee(sampleUrls: string[]): Promise<string | null> {
  for (const rawUrl of sampleUrls) {
    try {
      const parsed = new URL(rawUrl);
      if (!parsed.hostname.includes('recruitee.com')) continue;
      const host = parsed.hostname;
      // https://<subdomain>.recruitee.com/
      const res = await fetchWithTimeout(`https://${host}/`);
      if (res.status === 200) {
        const html = await res.text();
        const matches = html.matchAll(/href="(https?:\/\/[^"]+)"/g);
        for (const m of matches) {
          const dom = cleanDomain(m[1]);
          if (dom && !dom.includes('recruitee')) return dom;
        }
      }
    } catch {}
  }
  return null;
}

async function discoverPersonio(sampleUrls: string[]): Promise<string | null> {
  for (const rawUrl of sampleUrls) {
    try {
      const parsed = new URL(rawUrl);
      if (!parsed.hostname.includes('personio.')) continue;
      const host = parsed.hostname;
      const res = await fetchWithTimeout(`https://${host}/`);
      if (res.status === 200) {
        const html = await res.text();
        // Look for impressum or external links
        const matches = html.matchAll(/href="(https?:\/\/[^"]+)"/g);
        for (const m of matches) {
          const dom = cleanDomain(m[1]);
          if (dom && !dom.includes('personio')) return dom;
        }
      }
    } catch {}
  }
  return null;
}

async function discoverTeamtailor(sampleUrls: string[]): Promise<string | null> {
  for (const rawUrl of sampleUrls) {
    try {
      const parsed = new URL(rawUrl);
      if (!parsed.hostname.includes('teamtailor.com')) continue;
      const host = parsed.hostname;
      const res = await fetchWithTimeout(`https://${host}/`);
      if (res.status === 200) {
        const html = await res.text();
        const matches = html.matchAll(/href="(https?:\/\/[^"]+)"/g);
        for (const m of matches) {
          const dom = cleanDomain(m[1]);
          if (dom && !dom.includes('teamtailor')) return dom;
        }
      }
    } catch {}
  }
  return null;
}

async function main() {
  const sample: SampleCompany[] = JSON.parse(fs.readFileSync('./scratch/ats-sample-200.json', 'utf8'));
  console.log(`Analyzing Method (b) across ${sample.length} companies...`);

  let requestCount = 0;
  let discoveredCount = 0;
  const discovered: Array<{
    company_key: string;
    discovered_domain: string;
    provider: string;
    source: string;
  }> = [];

  for (const comp of sample) {
    const urls = [...comp.sample_urls, ...comp.sample_apply_urls];
    let foundDomain: string | null = null;
    let usedProvider = '';

    if (comp.ats_providers.includes('workable')) {
      requestCount += 2;
      foundDomain = await discoverWorkable(urls);
      usedProvider = 'workable';
    } else if (comp.ats_providers.includes('recruitee')) {
      requestCount += 1;
      foundDomain = await discoverRecruitee(urls);
      usedProvider = 'recruitee';
    } else if (comp.ats_providers.includes('personio')) {
      requestCount += 1;
      foundDomain = await discoverPersonio(urls);
      usedProvider = 'personio';
    } else if (comp.ats_providers.includes('teamtailor')) {
      requestCount += 1;
      foundDomain = await discoverTeamtailor(urls);
      usedProvider = 'teamtailor';
    }

    if (foundDomain) {
      discovered.push({
        company_key: comp.company_key,
        discovered_domain: foundDomain,
        provider: usedProvider,
        source: `discovered:ats_api_${usedProvider}`,
      });
      discoveredCount++;
    }

    // Polite gap between outbound queries
    if (usedProvider) {
      await new Promise(r => setTimeout(r, 200));
    }
  }

  console.log(`\nMethod (b) Results:`);
  console.log(`Total sample size: ${sample.length}`);
  console.log(`Total HTTP requests made: ${requestCount}`);
  console.log(`Discovered domains: ${discoveredCount} / ${sample.length} (${(discoveredCount / sample.length * 100).toFixed(1)}% coverage)`);

  const providerCounts: Record<string, number> = {};
  for (const d of discovered) {
    providerCounts[d.provider] = (providerCounts[d.provider] || 0) + 1;
  }
  console.log(`Discovered breakdown by ATS:`, providerCounts);

  fs.writeFileSync('./scratch/method-b-results.json', JSON.stringify(discovered, null, 2));
  console.log(`Saved results to ./scratch/method-b-results.json`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
