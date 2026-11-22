import net from 'net';
import { describe, expect, it } from 'vitest';
import {
  assertSafeHost,
  ATS_AND_AGGREGATOR_DOMAINS,
  cleanCompanyForMatching,
  ConcurrencyLimiter,
  DOMAIN_OVERRIDES,
  extractDomainFromUrl,
  fetchHomepageMeta,
  fetchLogoForDomain,
  getImageDimensions,
  guessCompanyDomains,
  isAtsOrAggregatorHost,
  isPrivateOrBlockedIp,
  isValidImage,
  looselyMatchesCompany,
  matchesEtag,
  normalizeCompanyKey,
  processImageBytes,
  resolveDomainCandidates,
  resolveDomainCandidatesDetailed,
  safeFetchUrl,
} from '../src/logos';

describe('Company key normalization', () => {
  it('lowercases and trims company name', () => {
    expect(normalizeCompanyKey('  Razorpay  ')).toBe('razorpay');
    expect(normalizeCompanyKey('Google LLC')).toBe('google llc');
  });

  it('strips null bytes', () => {
    expect(normalizeCompanyKey('Stripe\0')).toBe('stripe');
    expect(normalizeCompanyKey('\0\0Acme\0')).toBe('acme');
  });
});

describe('SSRF IP blocker (isPrivateOrBlockedIp)', () => {
  it('blocks IPv4 loopback', () => {
    expect(isPrivateOrBlockedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrBlockedIp('127.0.1.1')).toBe(true);
    expect(isPrivateOrBlockedIp('127.255.255.255')).toBe(true);
  });

  it('blocks RFC 1918 private IPv4 ranges', () => {
    expect(isPrivateOrBlockedIp('10.0.0.1')).toBe(true);
    expect(isPrivateOrBlockedIp('10.255.255.255')).toBe(true);
    expect(isPrivateOrBlockedIp('172.16.0.1')).toBe(true);
    expect(isPrivateOrBlockedIp('172.31.255.255')).toBe(true);
    expect(isPrivateOrBlockedIp('192.168.0.1')).toBe(true);
    expect(isPrivateOrBlockedIp('192.168.1.100')).toBe(true);
  });

  it('blocks link-local and cloud metadata IPs', () => {
    expect(isPrivateOrBlockedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrBlockedIp('169.254.1.1')).toBe(true);
  });

  it('blocks carrier-grade NAT, current network, and multicast/broadcast', () => {
    expect(isPrivateOrBlockedIp('100.64.0.1')).toBe(true);
    expect(isPrivateOrBlockedIp('100.127.255.255')).toBe(true);
    expect(isPrivateOrBlockedIp('0.0.0.0')).toBe(true);
    expect(isPrivateOrBlockedIp('224.0.0.1')).toBe(true);
    expect(isPrivateOrBlockedIp('255.255.255.255')).toBe(true);
  });

  it('blocks IPv6 loopback, unspecified, and private/link-local', () => {
    expect(isPrivateOrBlockedIp('::1')).toBe(true);
    expect(isPrivateOrBlockedIp('::')).toBe(true);
    expect(isPrivateOrBlockedIp('fe80::1')).toBe(true);
    expect(isPrivateOrBlockedIp('fc00::1')).toBe(true);
    expect(isPrivateOrBlockedIp('fd12:3456:789a::1')).toBe(true);
    expect(isPrivateOrBlockedIp('ff02::1')).toBe(true);
  });

  it('blocks IPv4-mapped IPv6 representations of private IPs', () => {
    expect(isPrivateOrBlockedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrBlockedIp('::ffff:192.168.1.1')).toBe(true);
    expect(isPrivateOrBlockedIp('::ffff:169.254.169.254')).toBe(true);
  });

  it('blocks invalid or malformed IP strings', () => {
    expect(isPrivateOrBlockedIp('not-an-ip')).toBe(true);
    expect(isPrivateOrBlockedIp('999.999.999.999')).toBe(true);
    expect(isPrivateOrBlockedIp('')).toBe(true);
  });

  it('allows legitimate public IPv4 and IPv6 addresses', () => {
    expect(isPrivateOrBlockedIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrBlockedIp('1.1.1.1')).toBe(false);
    expect(isPrivateOrBlockedIp('93.184.216.34')).toBe(false);
    expect(isPrivateOrBlockedIp('172.15.0.1')).toBe(false);
    expect(isPrivateOrBlockedIp('172.32.0.1')).toBe(false);
    expect(isPrivateOrBlockedIp('2606:4700:4700::1111')).toBe(false);
  });
});

describe('Domain extraction and ATS filtering', () => {
  it('extracts domain from direct URLs', () => {
    expect(extractDomainFromUrl('https://stripe.com/careers/123')).toBe('stripe.com');
    expect(extractDomainFromUrl('https://www.razorpay.com/jobs')).toBe('razorpay.com');
    expect(extractDomainFromUrl('http://sub.domain.co.uk/path')).toBe('sub.domain.co.uk');
  });

  it('ignores ATS and job board aggregators', () => {
    expect(isAtsOrAggregatorHost('boards.greenhouse.io')).toBe(true);
    expect(isAtsOrAggregatorHost('jobs.lever.co')).toBe(true);
    expect(isAtsOrAggregatorHost('company.wd1.myworkdayjobs.com')).toBe(true);
    expect(isAtsOrAggregatorHost('himalayas.app')).toBe(true);

    expect(extractDomainFromUrl('https://boards.greenhouse.io/stripe/jobs/1')).toBeNull();
    expect(extractDomainFromUrl('https://jobs.lever.co/acme')).toBeNull();
    expect(extractDomainFromUrl('https://himalayas.app/companies/stripe')).toBeNull();
  });

  it('resolves domain candidates in priority order', () => {
    const rows = [
      { apply_url: 'https://boards.greenhouse.io/acme', url: 'https://acme.io/careers' },
      { apply_url: 'https://jobs.acme.io/position', url: null },
    ];
    const candidates = resolveDomainCandidates('acme', rows);
    expect(candidates).toContain('acme.io');
    expect(candidates).toContain('jobs.acme.io');
    expect(candidates).not.toContain('boards.greenhouse.io');
  });

  it('uses domain as-is when company is already a domain', () => {
    const candidates = resolveDomainCandidates('stripe.com', []);
    expect(candidates[0]).toBe('stripe.com');
  });

  it('falls back to .com for clean single word slugs', () => {
    const candidates = resolveDomainCandidates('airbnb', []);
    expect(candidates).toContain('airbnb.com');
  });
});

describe('ConcurrencyLimiter', () => {
  it('restricts concurrency to max allowed', async () => {
    const limiter = new ConcurrencyLimiter(2);
    let running = 0;
    let maxSeen = 0;

    const task = async () => {
      return limiter.run(async () => {
        running++;
        if (running > maxSeen) maxSeen = running;
        await new Promise((resolve) => setTimeout(resolve, 20));
        running--;
      });
    };

    await Promise.all([task(), task(), task(), task()]);
    expect(maxSeen).toBeLessThanOrEqual(2);
    expect(running).toBe(0);
  });
});

describe('Image validation and processing', () => {
  it('validates image types and magic bytes', () => {
    // 1x1 transparent PNG
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d450000000049454e44ae426082', 'hex');
    expect(isValidImage(png, 'image/png')).toBe(true);
    expect(isValidImage(png, 'application/octet-stream')).toBe(true);

    // Empty or non-image
    expect(isValidImage(Buffer.alloc(0))).toBe(false);
    expect(isValidImage(Buffer.from('Hello world!'), 'text/plain')).toBe(false);

    // Capped at 64 KB
    const big = Buffer.alloc(65 * 1024, 0);
    expect(isValidImage(big, 'image/png')).toBe(false);
  });

  it('processes image within size cap', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d450000000049454e44ae426082', 'hex');
    const res = await processImageBytes(png, 'image/png');
    expect(res).not.toBeNull();
    expect(res?.bytes.length).toBe(png.length);
  });
});

describe('Injected fetch and SSRF redirection guard', () => {
  const samplePng = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d450000000049454e44ae426082', 'hex');

  it('fetches logo successfully with custom mock fetch', async () => {
    const mockFetch: typeof fetch = async (url) => {
      if (String(url).endsWith('/favicon.ico')) {
        return new Response(samplePng, {
          status: 200,
          headers: { 'content-type': 'image/png', 'content-length': String(samplePng.length) },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await safeFetchUrl('https://example.com/favicon.ico', { fetchFn: mockFetch });
    expect(res).not.toBeNull();
    expect(res?.contentType).toBe('image/png');
    expect(res?.bytes.length).toBe(samplePng.length);
  });

  it('rejects responses over 64 KB', async () => {
    const huge = Buffer.alloc(70 * 1024, 0);
    const mockFetch: typeof fetch = async () => {
      return new Response(huge, {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(huge.length) },
      });
    };

    const res = await safeFetchUrl('https://example.com/favicon.ico', { fetchFn: mockFetch });
    expect(res).toBeNull();
  });

  it('follows safe redirects up to limit', async () => {
    let call = 0;
    const mockFetch: typeof fetch = async (url) => {
      call++;
      if (String(url) === 'https://example.com/favicon.ico') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://cdn.example.com/assets/favicon.ico' },
        });
      }
      if (String(url) === 'https://cdn.example.com/assets/favicon.ico') {
        return new Response(samplePng, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await safeFetchUrl('https://example.com/favicon.ico', {
      fetchFn: mockFetch,
      assertSafeHost: async (h) => {
        if (h === 'localhost' || h.endsWith('.local') || (net.isIP(h) && isPrivateOrBlockedIp(h))) {
          throw new Error('Blocked');
        }
      },
    });
    expect(res).not.toBeNull();
    expect(call).toBe(2);
  });

  it('assertSafeHost blocks localhost and IP literals', async () => {
    await expect(assertSafeHost('localhost')).rejects.toThrow();
    await expect(assertSafeHost('127.0.0.1')).rejects.toThrow();
    await expect(assertSafeHost('192.168.1.1')).rejects.toThrow();
    await expect(assertSafeHost('169.254.169.254')).rejects.toThrow();
    await expect(assertSafeHost('93.184.216.34')).resolves.toBeUndefined();
  });

  it('blocks redirects to localhost / private IP', async () => {
    const mockFetch: typeof fetch = async (url) => {
      if (String(url) === 'https://example.com/favicon.ico') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1:3000/secret' },
        });
      }
      return new Response('Should not be called', { status: 200 });
    };

    const res = await safeFetchUrl('https://example.com/favicon.ico', { fetchFn: mockFetch });
    expect(res).toBeNull();
  });

  it('fetchLogoForDomain falls back from favicon.ico to apple-touch-icon.png', async () => {
    const mockFetch: typeof fetch = async (url) => {
      if (String(url).endsWith('/favicon.ico')) {
        return new Response('Not found', { status: 404 });
      }
      if (String(url).endsWith('/apple-touch-icon.png')) {
        return new Response(samplePng, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await fetchLogoForDomain('example.com', { fetchFn: mockFetch });
    expect(res).not.toBeNull();
    expect(res?.contentType).toBe('image/png');
  });
});

describe('ETag matching (matchesEtag)', () => {
  it('matches exact and weak ETags', () => {
    expect(matchesEtag('"abc"', '"abc"')).toBe(true);
    expect(matchesEtag('W/"abc"', '"abc"')).toBe(true);
    expect(matchesEtag('"abc"', 'W/"abc"')).toBe(true);
    expect(matchesEtag('*', '"abc"')).toBe(true);
    expect(matchesEtag('"different"', '"abc"')).toBe(false);
    expect(matchesEtag(undefined, '"abc"')).toBe(false);
  });
});

describe('Company domains priority and seedDomain support', () => {
  it('consults seedDomain first before job rows and fallbacks', () => {
    const rows = [
      { apply_url: 'https://careers.acme.org', url: 'https://acme.org/jobs' },
    ];
    // seedDomain override:
    const candidates = resolveDomainCandidates('acme', rows, 'custom-acme.com');
    expect(candidates[0]).toBe('custom-acme.com');
    expect(candidates[1]).toBe('careers.acme.org');
    expect(candidates[2]).toBe('acme.org');
  });

  it('supports seedDomain array and cleans URLs / www prefixes', () => {
    const candidates = resolveDomainCandidates(
      'my-company',
      [],
      ['https://www.primary-domain.io/about', 'secondary.net']
    );
    expect(candidates[0]).toBe('primary-domain.io');
    expect(candidates[1]).toBe('secondary.net');
  });

  it('ignores ATS and aggregator hosts in seedDomain', () => {
    const candidates = resolveDomainCandidates('my-co', [], 'boards.greenhouse.io');
    expect(candidates).not.toContain('boards.greenhouse.io');
  });
});

describe('Diagnostics reporting in safeFetchUrl', () => {
  it('reports not_image when server returns 200 with HTML/text body', async () => {
    const mockFetch: typeof fetch = async () => {
      return new Response('<html><body>Not Found</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    };

    const diagnostics: any[] = [];
    const res = await safeFetchUrl('https://example.com/favicon.ico', {
      fetchFn: mockFetch,
      onDiagnostic: (d) => diagnostics.push(d),
    });

    expect(res).toBeNull();
    expect(diagnostics.some((d) => d.reason === 'not_image')).toBe(true);
  });

  it('reports http_error on non-200 responses', async () => {
    const mockFetch: typeof fetch = async () => {
      return new Response('Server Error', { status: 500 });
    };

    const diagnostics: any[] = [];
    const res = await safeFetchUrl('https://example.com/favicon.ico', {
      fetchFn: mockFetch,
      onDiagnostic: (d) => diagnostics.push(d),
    });

    expect(res).toBeNull();
    expect(diagnostics.some((d) => d.reason === 'http_error' && d.status === 500)).toBe(true);
  });

  it('reports ssrf_blocked when hostname fails SSRF validation', async () => {
    const diagnostics: any[] = [];
    const res = await safeFetchUrl('http://127.0.0.1/favicon.ico', {
      onDiagnostic: (d) => diagnostics.push(d),
    });

    expect(res).toBeNull();
    expect(diagnostics.some((d) => d.reason === 'ssrf_blocked')).toBe(true);
  });
});

describe('guessCompanyDomains and DOMAIN_OVERRIDES', () => {
  it('contains curated DOMAIN_OVERRIDES for major tech companies', () => {
    expect(DOMAIN_OVERRIDES['anthropic']).toBe('anthropic.com');
    expect(DOMAIN_OVERRIDES['openai']).toBe('openai.com');
    expect(DOMAIN_OVERRIDES['google']).toBe('google.com');
    expect(DOMAIN_OVERRIDES['stripe']).toBe('stripe.com');
    expect(DOMAIN_OVERRIDES['hugging face']).toBe('huggingface.co');
  });

  it('uses DOMAIN_OVERRIDES when present', () => {
    const domains = guessCompanyDomains('Anthropic');
    expect(domains).toContain('anthropic.com');
    expect(domains.length).toBe(1);
  });

  it('strips corporate suffixes and generates .com, .ai, .io, .co candidates', () => {
    const domains = guessCompanyDomains('Acme Technologies LLC');
    expect(domains).toEqual(['acme.com', 'acme.ai', 'acme.io', 'acme.co']);

    const corpDomains = guessCompanyDomains('Cyber Systems Corp');
    expect(corpDomains).toEqual(['cyber.com', 'cyber.ai', 'cyber.io', 'cyber.co']);

    const gmbhDomains = guessCompanyDomains('Deep Insights GmbH');
    expect(gmbhDomains).toEqual(['deepinsights.com', 'deepinsights.ai', 'deepinsights.io', 'deepinsights.co']);
  });

  it('handles empty or whitespace-only inputs gracefully', () => {
    expect(guessCompanyDomains('')).toEqual([]);
    expect(guessCompanyDomains('   ')).toEqual([]);
  });
});

describe('looselyMatchesCompany guard against wrong guesses', () => {
  it('matches company name within page title or og:site_name', () => {
    expect(looselyMatchesCompany('Stripe', 'Stripe | Financial Infrastructure for the Internet')).toBe(true);
    expect(looselyMatchesCompany('Anthropic', 'Anthropic \u2014 AI research and products')).toBe(true);
    expect(looselyMatchesCompany('OpenAI', 'OpenAI Research & Platform')).toBe(true);
  });

  it('strips corporate suffixes when matching', () => {
    expect(looselyMatchesCompany('Uber Technologies Inc', 'Uber - Earn Money or Ride')).toBe(true);
    expect(looselyMatchesCompany('Acme Labs Ltd', 'Welcome to the Acme Portal')).toBe(true);
  });

  it('matches multi-word token overlap', () => {
    expect(looselyMatchesCompany('Black Forest Labs', 'Black Forest Labs - Generative AI Models')).toBe(true);
    expect(looselyMatchesCompany('Bland AI', 'Bland AI: Automated phone calls at scale')).toBe(true);
  });

  it('rejects parked domains and domain-for-sale pages', () => {
    expect(looselyMatchesCompany('Acme', 'Buy this domain - acme.com is for sale on GoDaddy')).toBe(false);
    expect(looselyMatchesCompany('Nexus', 'HugeDomains.com - nexus.com is for sale')).toBe(false);
    expect(looselyMatchesCompany('Apex', 'Dan.com - buy apex.com')).toBe(false);
    expect(looselyMatchesCompany('Solar', 'This domain is parked free, courtesy of Namecheap')).toBe(false);
  });

  it('rejects completely mismatched company names', () => {
    expect(looselyMatchesCompany('Acme Technologies', 'Downtown Dental Clinic and Orthodontics')).toBe(false);
    expect(looselyMatchesCompany('Zenith', 'San Francisco Plumbing & Rooter')).toBe(false);
  });
});

describe('getImageDimensions', () => {
  function makePng(width: number, height: number): Buffer {
    const buf = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d450000000049454e44ae426082',
      'hex'
    );
    buf.writeUInt32BE(width, 16);
    buf.writeUInt32BE(height, 20);
    return buf;
  }

  it('correctly reads PNG dimensions', () => {
    const png = makePng(128, 128);
    expect(getImageDimensions(png)).toEqual({ width: 128, height: 128 });

    const smallPng = makePng(16, 16);
    expect(getImageDimensions(smallPng)).toEqual({ width: 16, height: 16 });
  });

  it('correctly reads GIF dimensions', () => {
    const gif = Buffer.alloc(16, 0);
    gif.write('GIF89a', 0, 'ascii');
    gif.writeUInt16LE(64, 6);
    gif.writeUInt16LE(48, 8);
    expect(getImageDimensions(gif)).toEqual({ width: 64, height: 48 });
  });

  it('correctly reads ICO dimensions taking max width/height', () => {
    const ico = Buffer.alloc(6 + 16 * 2, 0);
    ico.writeUInt16LE(0, 0);
    ico.writeUInt16LE(1, 2); // icon type
    ico.writeUInt16LE(2, 4); // 2 images

    // Entry 1: 16x16
    ico[6] = 16;
    ico[7] = 16;

    // Entry 2: 64x64
    ico[22] = 64;
    ico[23] = 64;

    expect(getImageDimensions(ico)).toEqual({ width: 64, height: 64 });
  });

  it('correctly reads SVG dimensions or defaults scalable vector', () => {
    const svgWithVb = Buffer.from('<svg viewBox="0 0 256 128"></svg>');
    expect(getImageDimensions(svgWithVb)).toEqual({ width: 256, height: 128 });

    const svgWithAttrs = Buffer.from('<svg width="80px" height="80px"></svg>');
    expect(getImageDimensions(svgWithAttrs)).toEqual({ width: 80, height: 80 });

    const bareSvg = Buffer.from('<svg><path d="M0 0"/></svg>');
    expect(getImageDimensions(bareSvg)).toEqual({ width: 100, height: 100 });
  });

  it('returns null on invalid or truncated buffers', () => {
    expect(getImageDimensions(Buffer.alloc(0))).toBeNull();
    expect(getImageDimensions(Buffer.from('not an image at all'))).toBeNull();
    expect(getImageDimensions(Buffer.from('89504e', 'hex'))).toBeNull();
  });
});

describe('fetchLogoForDomain with Google Favicon service fallback', () => {
  function makePng(width: number, height: number): Buffer {
    const buf = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d450000000049454e44ae426082',
      'hex'
    );
    buf.writeUInt32BE(width, 16);
    buf.writeUInt32BE(height, 20);
    return buf;
  }

  it('prefers direct favicon over Google fallback', async () => {
    const directPng = makePng(32, 32);
    const mockFetch: typeof fetch = async (url) => {
      if (String(url) === 'https://direct-brand.com/favicon.ico') {
        return new Response(directPng, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await fetchLogoForDomain('direct-brand.com', { fetchFn: mockFetch });
    expect(res).not.toBeNull();
    expect(res?.source).toBe('direct');
    expect(res?.width).toBe(32);
  });

  it('falls back to Google favicon service when direct fails and icon is >= 48px', async () => {
    const googlePng = makePng(128, 128);
    const mockFetch: typeof fetch = async (url) => {
      const u = String(url);
      if (u.includes('google.com/s2/favicons')) {
        return new Response(googlePng, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await fetchLogoForDomain('fallback-brand.com', {
      fetchFn: mockFetch,
      assertSafeHost: async () => {},
    });
    expect(res).not.toBeNull();
    expect(res?.source).toBe('google');
    expect(res?.width).toBe(128);
    expect(res?.height).toBe(128);
  });

  it('rejects Google favicon service images with width or height < 48px', async () => {
    const globe16Png = makePng(16, 16);
    const mockFetch: typeof fetch = async (url) => {
      const u = String(url);
      if (u.includes('google.com/s2/favicons')) {
        return new Response(globe16Png, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await fetchLogoForDomain('unknown-domain.xyz', {
      fetchFn: mockFetch,
      assertSafeHost: async () => {},
    });
    expect(res).toBeNull();
  });

  it('skips a 32px favicon.ico in favour of a 180px apple-touch-icon', async () => {
    const applePng = makePng(180, 180);
    const faviconPng = makePng(32, 32);
    let faviconFetched = false;

    const mockFetch: typeof fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/apple-touch-icon.png')) {
        return new Response(applePng, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      if (u.endsWith('/favicon.ico')) {
        faviconFetched = true;
        return new Response(faviconPng, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await fetchLogoForDomain('highres.com', {
      fetchFn: mockFetch,
      assertSafeHost: async () => {},
    });
    expect(res).not.toBeNull();
    expect(res?.source).toBe('direct');
    expect(res?.width).toBe(180);
    expect(res?.height).toBe(180);
    expect(faviconFetched).toBe(false);
  });

  it('returns the largest candidate found when everything is small (< 96px)', async () => {
    const apple16 = makePng(16, 16);
    const google64 = makePng(64, 64);
    const favicon32 = makePng(32, 32);

    const mockFetch: typeof fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/apple-touch-icon.png')) {
        return new Response(apple16, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      if (u.includes('google.com/s2/favicons')) {
        return new Response(google64, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      if (u.endsWith('/favicon.ico')) {
        return new Response(favicon32, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await fetchLogoForDomain('small-brand.com', {
      fetchFn: mockFetch,
      assertSafeHost: async () => {},
    });
    expect(res).not.toBeNull();
    expect(res?.source).toBe('google');
    expect(res?.width).toBe(64);
    expect(res?.height).toBe(64);
  });

  it('prefers largest raster candidate even when it is favicon.ico over smaller apple-touch-icon', async () => {
    const apple16 = makePng(16, 16);
    const favicon32 = makePng(32, 32);

    const mockFetch: typeof fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/apple-touch-icon.png')) {
        return new Response(apple16, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      if (u.endsWith('/favicon.ico')) {
        return new Response(favicon32, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await fetchLogoForDomain('tiny-brand.com', {
      fetchFn: mockFetch,
      assertSafeHost: async () => {},
    });
    expect(res).not.toBeNull();
    expect(res?.source).toBe('direct');
    expect(res?.width).toBe(32);
    expect(res?.height).toBe(32);
  });

  it('accepts an SVG candidate as large/scalable without fetching lower priority candidates', async () => {
    const svgContent = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2L2 22h20L12 2z"/></svg>';
    const svgBuffer = Buffer.from(svgContent, 'utf8');
    let faviconFetched = false;

    const mockFetch: typeof fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/apple-touch-icon.png')) {
        return new Response('Not found', { status: 404 });
      }
      if (u === 'https://svg-brand.com/logo.svg') {
        return new Response(svgBuffer, {
          status: 200,
          headers: { 'content-type': 'image/svg+xml' },
        });
      }
      if (u.endsWith('/favicon.ico')) {
        faviconFetched = true;
        return new Response(makePng(32, 32), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await fetchLogoForDomain('svg-brand.com', {
      fetchFn: mockFetch,
      assertSafeHost: async () => {},
      htmlIconUrl: 'https://svg-brand.com/logo.svg',
    });
    expect(res).not.toBeNull();
    expect(res?.source).toBe('direct');
    expect(res?.contentType).toBe('image/svg+xml');
    expect(faviconFetched).toBe(false);
  });
});

describe('resolveDomainCandidatesDetailed', () => {
  it('marks job-row and seed domains as not guessed, heuristics as guessed', () => {
    const rows = [{ apply_url: 'https://careers.acme.com/job/1', url: null }];
    const candidates = resolveDomainCandidatesDetailed('acme', rows, 'seed-acme.org');

    const seed = candidates.find((c) => c.domain === 'seed-acme.org');
    expect(seed).toBeDefined();
    expect(seed?.isGuessed).toBe(false);

    const job = candidates.find((c) => c.domain === 'careers.acme.com');
    expect(job).toBeDefined();
    expect(job?.isGuessed).toBe(false);

    const guessed = candidates.find((c) => c.domain === 'acme.com');
    expect(guessed).toBeDefined();
    expect(guessed?.isGuessed).toBe(true);
  });
});

import { domainLooksLikeCompany } from '../src/logos';
describe('domainLooksLikeCompany', () => {
  it('matches company labels, rejects unrelated job-board hosts', () => {
    expect(domainLooksLikeCompany('citi', 'jobs.citi.com')).toBe(true);
    expect(domainLooksLikeCompany('epam', 'careers.epam.com')).toBe(true);
    expect(domainLooksLikeCompany('wens', 'jobs.werkenvoornederland.nl')).toBe(false);
  });
});

describe('ATS host list', () => {
  it('covers the biggest shared hosts', () => {
    for (const h of ['recruiting.paylocity.com', 'x.teamtailor.com', 'jobs.gem.com', 'join.com', 'recruiting.ultipro.com'])
      expect(isAtsOrAggregatorHost(h)).toBe(true);
    expect(isAtsOrAggregatorHost('careers.epam.com')).toBe(false);
  });
});

describe('normalizeCompanyKey drops ATS tags', () => {
  it('one logo key per employer', () => {
    expect(normalizeCompanyKey('Cisco (cisco)')).toBe('cisco');
    expect(normalizeCompanyKey('Pwc (Nonpublic Postings)')).toBe('pwc');
    expect(normalizeCompanyKey('Acme (India)')).toBe('acme (india)');
  });
});

import {
  getLogoUrlOverride,
  isPlaceholderOrBlankImage,
  isTenantIdLike,
  LOGO_URL_OVERRIDES,
} from '../src/logos';

describe('Tenant ID rejection (isTenantIdLike)', () => {
  it('detects UUIDs and tenant IDs', () => {
    expect(isTenantIdLike('5c7e1b2a-0000-4000-8000-000000000001')).toBe(true);
    expect(isTenantIdLike('00000000-0000-0000-0000-000000000000')).toBe(true);
    expect(isTenantIdLike('3682592ef7498cb9987654e0e7b2bbb43f397d96ca5fd5022e396f07b78f8167')).toBe(true);
    expect(isTenantIdLike('tenant_abc12345')).toBe(true);
    expect(isTenantIdLike('org-12345678')).toBe(true);
  });

  it('allows valid company names', () => {
    expect(isTenantIdLike('Google')).toBe(false);
    expect(isTenantIdLike('Bajaj Finserv')).toBe(false);
    expect(isTenantIdLike('Larsen & Toubro')).toBe(false);
    expect(isTenantIdLike("Macy's")).toBe(false);
    expect(isTenantIdLike('Equitas')).toBe(false);
  });
});

describe('Direct logo URL overrides', () => {
  it('has entries for Bajaj Finserv, Larsen & Toubro, Macy\'s, and Equitas', () => {
    expect(LOGO_URL_OVERRIDES['bajaj finserv']).toBeDefined();
    expect(LOGO_URL_OVERRIDES['larsen & toubro']).toBeDefined();
    expect(LOGO_URL_OVERRIDES["macy's"]).toBeDefined();
    expect(LOGO_URL_OVERRIDES['equitas']).toBeDefined();
  });

  it('resolves overrides via getLogoUrlOverride', async () => {
    expect(await getLogoUrlOverride('Bajaj Finserv')).toContain('wikimedia.org');
    expect(await getLogoUrlOverride('Larsen & Toubro')).toContain('wikimedia.org');
    expect(await getLogoUrlOverride("Macy's")).toContain('wikimedia.org');
    expect(await getLogoUrlOverride('Equitas')).toContain('wikimedia.org');
  });
});

describe('Placeholder and blank image rejection (isPlaceholderOrBlankImage)', () => {
  it('rejects tiny buffers (< 100 bytes)', () => {
    const tiny = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d450000000049454e44ae426082', 'hex');
    expect(isPlaceholderOrBlankImage(tiny, 'image/png').isPlaceholder).toBe(true);
  });

  it('rejects empty and solid background SVGs', () => {
    const empty = Buffer.from('<svg width="100" height="100"></svg>');
    expect(isPlaceholderOrBlankImage(empty, 'image/svg+xml').isPlaceholder).toBe(true);
  });

  it('accepts valid SVG marks', () => {
    const valid = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="20" fill="blue"/></svg>');
    expect(isPlaceholderOrBlankImage(valid, 'image/svg+xml').isPlaceholder).toBe(false);
  });
});
