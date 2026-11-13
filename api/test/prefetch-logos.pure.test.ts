import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  classifyFailureWithoutCandidates,
  cleanCompanyName,
  cleanupChunkSharedDomains,
  GlobalRateLimiter,
  HostPolitenessLimiter,
  parseArgs,
  resolveCompanyLogo,
  seedBundledLogos,
  SharedHostTracker,
} from '../scripts/prefetch-logos';
import {
  decodeHtmlEntities,
  getLogoUrlOverride,
  isGenericCompanyName,
  isPlaceholderOrBlankImage,
  isTenantIdLike,
  LOGO_URL_OVERRIDES,
  normalizeCompanyKey,
} from '../src/logos';

// Valid 64x64 checkerboard test PNG (passes quality / placeholder checks)
const samplePng = Buffer.from(
  '89504e470d0a1a0a0000000d494844520000004000000040080600000000000000000000cf49444154789cedd0b10900311003c12bfd3bf777e0ec181914281c583467be73db9cfb5ef7a303b4ef013a40fb1ea003b4ef013a40fb490f5cf73c407b1ea03d0fd09e0768cf03b4e701daf300eee303777d0fd001daf7001da07d0fd001daf780f4c075cf03b4e701daf300ed7980f63c407b1ea03d0fe03e3e70d7f7001da07d0fd001daf7001da07d0f480f5cf73c407b1ea03d0fd09e0768cf03b4e701daf300eee303777d0fd001daf7001da07d0fd001daf780f4c075cf03b4e701daf300ed7980f63c407b1ea03d0fc0fe075ab5e24a000000000000000049454e4400000000',
  'hex'
);

// 1x1 67-byte placeholder PNG
const placeholder1x1 = Buffer.from(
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
    const buf = Buffer.from(samplePng);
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

describe('HTML entity decoding and generic company names', () => {
  it('decodes HTML entities in company names', () => {
    expect(decodeHtmlEntities('Johnson &amp; Johnson')).toBe('Johnson & Johnson');
    expect(decodeHtmlEntities('AT&amp;T')).toBe('AT&T');
    expect(decodeHtmlEntities('Ben &amp; Jerry&#39;s')).toBe("Ben & Jerry's");
    expect(decodeHtmlEntities('Marks &amp; Spencer')).toBe('Marks & Spencer');
    expect(decodeHtmlEntities('A &quot;Quote&quot; &lt;Test&gt;')).toBe('A "Quote" <Test>');
  });

  it('normalizeCompanyKey and cleanCompanyName decode HTML entities', () => {
    expect(normalizeCompanyKey('Johnson &amp; Johnson')).toBe('johnson & johnson');
    expect(cleanCompanyName('  Johnson &amp; Johnson  ')).toBe('johnson & johnson');
    expect(normalizeCompanyKey('AT&amp;T')).toBe('at&t');
  });

  it('identifies generic company names (apply, careers, jobs, empleos, nc)', () => {
    for (const name of ['apply', 'Apply', 'careers', 'Careers', 'jobs', 'JOBS', 'empleos', 'Empleos', 'nc', 'NC']) {
      expect(isGenericCompanyName(name)).toBe(true);
    }
    expect(isGenericCompanyName('Google')).toBe(false);
    expect(isGenericCompanyName('Stripe')).toBe(false);
    expect(isGenericCompanyName('Razorpay')).toBe(false);
  });

  it('resolveCompanyLogo skips generic company names immediately', async () => {
    for (const generic of ['apply', 'careers', 'jobs', 'empleos', 'nc']) {
      const res = await resolveCompanyLogo(generic, [{ apply_url: 'https://example.com/apply', url: null }], undefined);
      expect(res.success).toBe(false);
      expect(res.reason).toBe('generic_name');
    }
  });

  it('resolveCompanyLogo decodes HTML entities before resolving domains', async () => {
    const mockFetch: typeof fetch = async (url) => {
      const parsed = new URL(String(url));
      if (parsed.hostname === 'johnsonjohnson.com') {
        return new Response(samplePng, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await resolveCompanyLogo(
      'Johnson &amp; Johnson',
      [{ apply_url: 'https://johnsonjohnson.com/careers/1', url: null }],
      undefined,
      { fetchFn: mockFetch, assertSafeHost: async () => {} }
    );

    expect(res.success).toBe(true);
    expect(res.domain).toBe('johnsonjohnson.com');
  });
});

describe('SharedHostTracker safety net', () => {
  it('allows domain claimed by <= 3 companies in the same run', async () => {
    const tracker = new SharedHostTracker();
    const c1 = await tracker.recordAndCheck('mycorp.com', 'company-1');
    expect(c1.isShared).toBe(false);
    expect(c1.count).toBe(1);

    const c2 = await tracker.recordAndCheck('mycorp.com', 'company-2');
    expect(c2.isShared).toBe(false);
    expect(c2.count).toBe(2);

    const c3 = await tracker.recordAndCheck('mycorp.com', 'company-3');
    expect(c3.isShared).toBe(false);
    expect(c3.count).toBe(3);
  });

  it('flags domain as shared host when claimed by > 3 companies in the same run', async () => {
    const tracker = new SharedHostTracker();
    await tracker.recordAndCheck('shared-portal.com', 'company-1');
    await tracker.recordAndCheck('shared-portal.com', 'company-2');
    await tracker.recordAndCheck('shared-portal.com', 'company-3');

    // 4th company triggers shared host threshold
    const c4 = await tracker.recordAndCheck('shared-portal.com', 'company-4');
    expect(c4.isShared).toBe(true);
    expect(c4.count).toBe(4);
    expect(tracker.sharedHosts.has('shared-portal.com')).toBe(true);

    // Subsequent company is immediately flagged
    const c5 = await tracker.recordAndCheck('shared-portal.com', 'company-5');
    expect(c5.isShared).toBe(true);
  });

  it('flags domain if already in company_domains for > 3 companies', async () => {
    const mockDbLookup = async (domain: string) => (domain === 'existing-shared.com' ? 5 : 1);
    const tracker = new SharedHostTracker(mockDbLookup);

    const res = await tracker.recordAndCheck('existing-shared.com', 'new-company');
    expect(res.isShared).toBe(true);
    expect(res.count).toBe(5);
    expect(tracker.sharedHosts.has('existing-shared.com')).toBe(true);
  });

  it('resolveCompanyLogo rejects shared host and counts under shared_host', async () => {
    const tracker = new SharedHostTracker();
    const mockFetch: typeof fetch = async () => {
      return new Response(samplePng, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    };

    // First 3 companies claim custom-board.org
    for (let i = 1; i <= 3; i++) {
      const res = await resolveCompanyLogo(
        `corp-${i}`,
        [{ apply_url: 'https://custom-board.org/apply', url: null }],
        undefined,
        { fetchFn: mockFetch, assertSafeHost: async () => {}, sharedHostTracker: tracker }
      );
      expect(res.success).toBe(true);
    }

    // 4th company attempts to claim custom-board.org -> rejected as shared host
    const res4 = await resolveCompanyLogo(
      'corp-4',
      [{ apply_url: 'https://custom-board.org/apply', url: null }],
      undefined,
      { fetchFn: mockFetch, assertSafeHost: async () => {}, sharedHostTracker: tracker }
    );
    expect(res4.success).toBe(false);
    expect(res4.reason).toBe('shared_host');
    expect(res4.domain).toBe('custom-board.org');
  });

  it('cleanupChunkSharedDomains identifies domains with > 3 claimants', async () => {
    const chunkPairs = [
      { company: 'c1', domain: 'shared.org' },
      { company: 'c2', domain: 'shared.org' },
      { company: 'c3', domain: 'shared.org' },
      { company: 'c4', domain: 'shared.org' },
      { company: 'c5', domain: 'unique.com' },
    ];

    const cleaned = await cleanupChunkSharedDomains(chunkPairs, false);
    expect(cleaned.length).toBe(1);
    expect(cleaned[0].domain).toBe('shared.org');
    expect(cleaned[0].deletedCompanies).toEqual(['c1', 'c2', 'c3', 'c4']);
  });
});


describe('Tenant ID and hex token rejection (isTenantIdLike)', () => {
  it('identifies UUIDs and hex tenant IDs', () => {
    expect(isTenantIdLike('5c7e1b2a-0000-4000-8000-000000000001')).toBe(true);
    expect(isTenantIdLike('44444444-4444-4444-8444-444444444444')).toBe(true);
    expect(isTenantIdLike('3682592ef7498cb9987654e0e7b2bbb43f397d96ca5fd5022e396f07b78f8167')).toBe(true);
    expect(isTenantIdLike('64f1a2b3c4d5e6f7a8b9c0d1')).toBe(true);
    expect(isTenantIdLike('tenant_1234abcd')).toBe(true);
    expect(isTenantIdLike('org-8f9e0a1b2c3d')).toBe(true);
  });

  it('does not reject ordinary company names', () => {
    expect(isTenantIdLike('Google')).toBe(false);
    expect(isTenantIdLike('Stripe')).toBe(false);
    expect(isTenantIdLike('Acme Corp')).toBe(false);
    expect(isTenantIdLike('Bajaj Finserv')).toBe(false);
    expect(isTenantIdLike('Larsen & Toubro')).toBe(false);
    expect(isTenantIdLike("Macy's")).toBe(false);
    expect(isTenantIdLike('Equitas')).toBe(false);
  });

  it('resolveCompanyLogo skips tenant IDs immediately without outbound lookups', async () => {
    let fetchCalled = false;
    const mockFetch: typeof fetch = async () => {
      fetchCalled = true;
      return new Response(samplePng, { status: 200, headers: { 'content-type': 'image/png' } });
    };

    const res = await resolveCompanyLogo(
      '5c7e1b2a-0000-4000-8000-000000000001',
      [{ apply_url: 'https://example.com/job', url: null }],
      undefined,
      { fetchFn: mockFetch, assertSafeHost: async () => {} }
    );

    expect(res.success).toBe(false);
    expect(res.reason).toBe('generic_name');
    expect(fetchCalled).toBe(false);
  });
});

describe('Direct Logo URL Overrides', () => {
  it('contains verified direct image URLs for Bajaj Finserv, Larsen & Toubro, Macy\'s, and Equitas', () => {
    expect(LOGO_URL_OVERRIDES['bajaj finserv']).toContain('wikimedia.org');
    expect(LOGO_URL_OVERRIDES['larsen & toubro']).toContain('wikimedia.org');
    expect(LOGO_URL_OVERRIDES["macy's"]).toContain('wikimedia.org');
    expect(LOGO_URL_OVERRIDES['equitas']).toContain('wikimedia.org');
  });

  it('resolves direct override via getLogoUrlOverride', async () => {
    expect(await getLogoUrlOverride('Bajaj Finserv')).toBe(LOGO_URL_OVERRIDES['bajaj finserv']);
    expect(await getLogoUrlOverride('Larsen & Toubro')).toBe(LOGO_URL_OVERRIDES['larsen & toubro']);
    expect(await getLogoUrlOverride("Macy's")).toBe(LOGO_URL_OVERRIDES["macy's"]);
    expect(await getLogoUrlOverride('Equitas')).toBe(LOGO_URL_OVERRIDES['equitas']);
  });

  it('resolveCompanyLogo prioritizes direct logo URL override and fetches image', async () => {
    const fetchedUrls: string[] = [];
    const mockFetch: typeof fetch = async (url) => {
      fetchedUrls.push(String(url));
      return new Response(samplePng, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    };

    const res = await resolveCompanyLogo(
      'Bajaj Finserv',
      [{ apply_url: 'https://wrong-board.com/job', url: null }],
      undefined,
      { fetchFn: mockFetch, assertSafeHost: async () => {} }
    );

    expect(res.success).toBe(true);
    expect(res.source).toBe('direct');
    expect(fetchedUrls[0]).toBe(LOGO_URL_OVERRIDES['bajaj finserv']);
  });
});

describe('Tightened placeholder and blank image rejection (isPlaceholderOrBlankImage)', () => {
  it('rejects 1x1 and tiny files', () => {
    const res = isPlaceholderOrBlankImage(placeholder1x1, 'image/png');
    expect(res.isPlaceholder).toBe(true);
  });

  it('rejects empty or trivial SVG files', () => {
    const emptySvg = Buffer.from('<svg width="100" height="100"></svg>', 'utf8');
    expect(isPlaceholderOrBlankImage(emptySvg, 'image/svg+xml').isPlaceholder).toBe(true);

    const rectOnlySvg = Buffer.from('<svg width="100" height="100"><rect width="100%" height="100%" fill="#ffffff"/></svg>', 'utf8');
    expect(isPlaceholderOrBlankImage(rectOnlySvg, 'image/svg+xml').isPlaceholder).toBe(true);
  });

  it('accepts valid SVG with visual paths', () => {
    const validSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><path d="M10 10 H 90 V 90 H 10 L 10 10" fill="red"/></svg>', 'utf8');
    expect(isPlaceholderOrBlankImage(validSvg, 'image/svg+xml').isPlaceholder).toBe(false);
  });

  it('accepts valid 64x64 non-solid PNG', () => {
    const res = isPlaceholderOrBlankImage(samplePng, 'image/png');
    expect(res.isPlaceholder).toBe(false);
  });

  it('resolveCompanyLogo rejects placeholder logo when fetched', async () => {
    const mockFetch: typeof fetch = async () => {
      return new Response(placeholder1x1, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    };

    const res = await resolveCompanyLogo(
      'acme robotics',
      [{ apply_url: 'https://acme-robotics.com/apply', url: null }],
      undefined,
      { fetchFn: mockFetch, assertSafeHost: async () => {} }
    );

    expect(res.success).toBe(false);
    expect(res.reason).toBe('not_image');
  });
});
