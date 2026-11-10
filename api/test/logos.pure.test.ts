import net from 'net';
import { describe, expect, it } from 'vitest';
import {
  assertSafeHost,
  ATS_AND_AGGREGATOR_DOMAINS,
  ConcurrencyLimiter,
  extractDomainFromUrl,
  fetchLogoForDomain,
  isAtsOrAggregatorHost,
  isPrivateOrBlockedIp,
  isValidImage,
  matchesEtag,
  normalizeCompanyKey,
  processImageBytes,
  resolveDomainCandidates,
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
