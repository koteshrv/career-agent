import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  classifyFailureWithoutCandidates,
  GlobalRateLimiter,
  HostPolitenessLimiter,
  parseArgs,
  resolveCompanyLogo,
  seedBundledLogos,
} from '../scripts/prefetch-logos';

const samplePng = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d450000000049454e44ae426082',
  'hex'
);

describe('Prefetch CLI argument parsing', () => {
  it('defaults to dryRun when neither --write nor --dry-run is specified', () => {
    const args = parseArgs(['--limit', '100']);
    expect(args.dryRun).toBe(true);
    expect(args.write).toBe(false);
    expect(args.limit).toBe(100);
  });

  it('respects --write flag', () => {
    const args = parseArgs(['--write', '--limit', '50']);
    expect(args.write).toBe(true);
    expect(args.dryRun).toBe(false);
    expect(args.limit).toBe(50);
  });

  it('bounds concurrency between 1 and 8', () => {
    const argsHigh = parseArgs(['--concurrency', '20']);
    expect(argsHigh.concurrency).toBe(8);

    const argsLow = parseArgs(['--concurrency', '0']);
    expect(argsLow.concurrency).toBe(1);

    const argsNormal = parseArgs(['--concurrency', '4']);
    expect(argsNormal.concurrency).toBe(4);
  });

  it('parses --offset and --rate correctly', () => {
    const args = parseArgs(['--offset', '50', '--rate', '5']);
    expect(args.offset).toBe(50);
    expect(args.rateLimitPerSec).toBe(5);
  });
});

describe('Failure classification without candidates', () => {
  it('classifies as ats_only when all URLs are known ATS / aggregators', () => {
    const urls = [
      'https://boards.greenhouse.io/acmeco/jobs/123',
      'https://jobs.lever.co/acmeco',
    ];
    expect(classifyFailureWithoutCandidates(urls)).toBe('ats_only');
  });

  it('classifies as no_domain when no URLs exist', () => {
    expect(classifyFailureWithoutCandidates([])).toBe('no_domain');
  });
});

describe('resolveCompanyLogo', () => {
  it('resolves and fetches logo successfully with mock fetch', async () => {
    const mockFetch: typeof fetch = async (url) => {
      if (String(url).startsWith('https://custom-brand.org/')) {
        return new Response(samplePng, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const result = await resolveCompanyLogo(
      'some complex company name with spaces',
      [{ apply_url: 'https://custom-brand.org/apply', url: null }],
      undefined,
      { fetchFn: mockFetch, assertSafeHost: async () => {} }
    );

    expect(result.success).toBe(true);
    expect(result.domain).toBe('custom-brand.org');
    expect(result.fetched?.contentType).toBe('image/png');
  });

  it('prioritizes seedDomain override over job rows', async () => {
    const fetchedDomains: string[] = [];
    const mockFetch: typeof fetch = async (url) => {
      const parsed = new URL(String(url));
      fetchedDomains.push(parsed.hostname);
      if (parsed.hostname === 'override-seed.com') {
        return new Response(samplePng, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const result = await resolveCompanyLogo(
      'some company',
      [{ apply_url: 'https://from-jobs.com/apply', url: null }],
      'override-seed.com',
      { fetchFn: mockFetch, assertSafeHost: async () => {} }
    );

    expect(result.success).toBe(true);
    expect(result.domain).toBe('override-seed.com');
    expect(fetchedDomains[0]).toBe('override-seed.com');
  });

  it('reports ats_only when all job URLs are ATS and no candidate is formed', async () => {
    const result = await resolveCompanyLogo(
      'some complicated company name 123',
      [
        { apply_url: 'https://boards.greenhouse.io/corp/1', url: null },
        { apply_url: null, url: 'https://jobs.lever.co/corp' },
      ],
      undefined
    );

    expect(result.success).toBe(false);
    expect(result.reason).toBe('ats_only');
  });

  it('reports no_domain when no URLs exist and company cannot form a candidate', async () => {
    const result = await resolveCompanyLogo('multi word enterprise company', [], undefined);
    expect(result.success).toBe(false);
    expect(result.reason).toBe('no_domain');
  });

  it('reports not_image when server responds 200 with HTML or non-image content', async () => {
    const mockFetch: typeof fetch = async () => {
      return new Response('<!DOCTYPE html><html><body>Error Page</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    };

    const result = await resolveCompanyLogo(
      'acmecorp',
      [],
      'acmecorp.com',
      { fetchFn: mockFetch }
    );

    expect(result.success).toBe(false);
    expect(result.reason).toBe('not_image');
  });

  it('reports fetch_failed on HTTP 404 or network errors', async () => {
    const mockFetch: typeof fetch = async () => {
      return new Response('Not Found', { status: 404 });
    };

    const result = await resolveCompanyLogo(
      'acmecorp',
      [],
      'acmecorp.com',
      { fetchFn: mockFetch }
    );

    expect(result.success).toBe(false);
    expect(result.reason).toBe('fetch_failed');
  });
});

describe('GlobalRateLimiter and HostPolitenessLimiter', () => {
  it('GlobalRateLimiter throttles requests to interval', async () => {
    const limiter = new GlobalRateLimiter(20); // 50ms interval
    const start = Date.now();
    await limiter.acquire();
    await limiter.acquire();
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(40);
  });

  it('HostPolitenessLimiter ensures serial execution per host', async () => {
    const hostLimiter = new HostPolitenessLimiter(30);
    let active = 0;
    let maxConcurrent = 0;

    const op = async (host: string) => {
      return hostLimiter.runWithHost(host, async () => {
        active++;
        if (active > maxConcurrent) maxConcurrent = active;
        await new Promise((r) => setTimeout(r, 20));
        active--;
      });
    };

    // 3 calls to the same host
    await Promise.all([op('example.com'), op('example.com'), op('example.com')]);
    expect(maxConcurrent).toBe(1);
    expect(active).toBe(0);
  });
});

describe('Guard against wrong guesses in resolveCompanyLogo', () => {
  function makePng(width: number, height: number): Buffer {
    const buf = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d450000000049454e44ae426082',
      'hex'
    );
    buf.writeUInt32BE(width, 16);
    buf.writeUInt32BE(height, 20);
    return buf;
  }

  it('accepts guessed domain when homepage title matches and logo >= 48px', async () => {
    const validLogo = makePng(64, 64);
    const mockFetch: typeof fetch = async (url) => {
      const u = String(url);
      if (u === 'https://foobartech.com') {
        return new Response('<html><head><title>FooBar Tech | Modern Cloud</title></head></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (u === 'https://foobartech.com/favicon.ico') {
        return new Response(validLogo, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await resolveCompanyLogo(
      'foobar tech',
      [],
      undefined,
      { fetchFn: mockFetch, assertSafeHost: async () => {} }
    );

    expect(res.success).toBe(true);
    expect(res.domain).toBe('foobartech.com');
  });

  it('rejects guessed domain when homepage title does not match company name', async () => {
    const validLogo = makePng(64, 64);
    const mockFetch: typeof fetch = async (url) => {
      const u = String(url);
      if (u === 'https://foobartech.com') {
        return new Response('<html><head><title>Downtown Auto Repair Shop</title></head></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (u === 'https://foobartech.com/favicon.ico') {
        return new Response(validLogo, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await resolveCompanyLogo(
      'foobar tech',
      [],
      undefined,
      { fetchFn: mockFetch, assertSafeHost: async () => {} }
    );

    expect(res.success).toBe(false);
  });

  it('rejects guessed domain when homepage matches but logo is < 48px', async () => {
    const tinyLogo = makePng(16, 16);
    const mockFetch: typeof fetch = async (url) => {
      const u = String(url);
      if (u === 'https://foobartech.com') {
        return new Response('<html><head><title>FooBar Tech | Modern Cloud</title></head></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (u === 'https://foobartech.com/favicon.ico') {
        return new Response(tinyLogo, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await resolveCompanyLogo(
      'foobar tech',
      [],
      undefined,
      { fetchFn: mockFetch, assertSafeHost: async () => {} }
    );

    expect(res.success).toBe(false);
  });
});

describe('seedBundledLogos', () => {
  // Needs the sibling web repo checked out; skipped on CI.
  it.skipIf(!existsSync('~/career-agent-web/src/data/logos.json'))('reads and validates bundled web logos without errors in dry-run mode', async () => {
    const res = await seedBundledLogos({
      write: false,
      logosJsonPath: '~/career-agent-web/src/data/logos.json',
      logosDirPath: '~/career-agent-web/public/logos',
    });

    expect(res.total).toBeGreaterThanOrEqual(280);
    expect(res.seeded).toBe(res.total);
    expect(res.errors).toBe(0);
  });
});
