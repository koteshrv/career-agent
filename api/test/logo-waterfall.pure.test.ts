import { realPng } from './pngFixture';
import { describe, expect, it, beforeEach } from 'vitest';
import {
  LOGO_GOOD_PX,
  LOGO_MIN_PX,
  LOGO_OUT_PX,
  candidateScore,
  hasSharp,
  icoLargestImage,
  isGoodEnough,
  isLowRes,
  isSquareish,
  maxDeclaredSize,
  normalizeLogo,
  pickBest,
  type LogoCandidate,
} from '../src/logoImage';
import { clearWikidataCache, fetchLogoForDomain, hostMatchesDomain, parseHeadAssets, wikidataLogoUrl } from '../src/logos';

const c = (tier: LogoCandidate['tier'], width: number, height = width, svg = false): LogoCandidate => ({ tier, width, height, svg });

// --- in-memory fixtures ---
function pngHeader(w: number, h: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(b);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}
function bmpEntry(w: number, h: number): Buffer {
  const dib = Buffer.alloc(40 + w * h * 4 + Math.ceil(w / 32) * 4 * h);
  dib.writeUInt32LE(40, 0); dib.writeInt32LE(w, 4); dib.writeInt32LE(h * 2, 8);
  dib.writeUInt16LE(1, 12); dib.writeUInt16LE(32, 14);
  for (let i = 0; i < w * h; i++) { const o = 40 + i * 4; dib[o] = 0; dib[o + 1] = 0; dib[o + 2] = 255; dib[o + 3] = 255; } // opaque red (BGRA)
  return dib;
}
function ico(entries: Array<{ w: number; h: number; data: Buffer }>): Buffer {
  const head = Buffer.alloc(6 + entries.length * 16);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(entries.length, 4);
  let off = head.length;
  entries.forEach((e, i) => {
    const o = 6 + i * 16;
    head[o] = e.w >= 256 ? 0 : e.w; head[o + 1] = e.h >= 256 ? 0 : e.h;
    head.writeUInt32LE(e.data.length, o + 8); head.writeUInt32LE(off, o + 12);
    off += e.data.length;
  });
  return Buffer.concat([head, ...entries.map((e) => e.data)]);
}

describe('candidate scoring and selection', () => {
  it('scores the shortest decoded side; SVG counts as a full render', () => {
    expect(candidateScore(c('site', 180, 180))).toBe(180);
    expect(candidateScore(c('site', 256, 100))).toBe(100);
    expect(candidateScore(c('wikidata', 1, 1, true))).toBe(LOGO_OUT_PX);
  });

  it('picks the larger image regardless of order', () => {
    expect(pickBest([c('site', 32), c('google', 180), c('site', 64)])?.tier).toBe('google');
    expect(pickBest([])).toBeNull();
  });

  it('breaks equal scores toward the higher tier (override > wikidata > site > google)', () => {
    expect(pickBest([c('google', 128), c('site', 128), c('wikidata', 128)])?.tier).toBe('wikidata');
    expect(pickBest([c('site', 128), c('override', 128)])?.tier).toBe('override');
  });

  it('a bigger site icon beats a smaller curated one only when the curated one is smaller', () => {
    expect(pickBest([c('override', 40), c('site', 180)])?.tier).toBe('site');
  });

  it('thresholds: below 64 is low-res, 128 or SVG ends the walk', () => {
    expect(LOGO_MIN_PX).toBe(64);
    expect(isLowRes(c('site', 63))).toBe(true);
    expect(isLowRes(c('site', 64))).toBe(false);
    expect(isLowRes(c('site', 16, 16, true))).toBe(false);
    expect(isGoodEnough(c('site', LOGO_GOOD_PX - 1))).toBe(false);
    expect(isGoodEnough(c('site', LOGO_GOOD_PX))).toBe(true);
    expect(isGoodEnough(c('site', 1, 1, true))).toBe(true);
  });

  it('og:image must be square-ish, sizes attribute reads the largest edge', () => {
    expect(isSquareish(512, 512)).toBe(true);
    expect(isSquareish(1200, 630)).toBe(false);
    expect(maxDeclaredSize('16x16 32x32 180x180')).toBe(180);
    expect(maxDeclaredSize('any')).toBe(0);
    expect(maxDeclaredSize(undefined)).toBe(0);
  });
});

describe('ICO handling', () => {
  it('picks the largest embedded PNG', () => {
    const r = icoLargestImage(ico([{ w: 16, h: 16, data: pngHeader(16, 16) }, { w: 48, h: 48, data: pngHeader(48, 48) }]));
    expect(r).toMatchObject({ kind: 'png', width: 48, height: 48 });
  });

  it('reads a 32-bit BMP entry as RGBA and skips non-32-bit ones', () => {
    const r = icoLargestImage(ico([{ w: 16, h: 16, data: bmpEntry(16, 16) }]));
    expect(r).toMatchObject({ kind: 'bmp', width: 16, height: 16 });
    expect([...r!.data.subarray(0, 4)]).toEqual([255, 0, 0, 255]); // red, opaque, after BGRA->RGBA
    const bad = bmpEntry(16, 16);
    bad.writeUInt16LE(8, 14);
    expect(icoLargestImage(ico([{ w: 16, h: 16, data: bad }]))).toBeNull();
  });

  it('rejects garbage and truncated directories', () => {
    expect(icoLargestImage(Buffer.from('not an icon at all'))).toBeNull();
    const t = ico([{ w: 16, h: 16, data: pngHeader(16, 16) }]).subarray(0, 12);
    expect(icoLargestImage(t)).toBeNull();
  });

  it.runIf(hasSharp())('normalises an ICO to webp, never enlarged', async () => {
    const n = await normalizeLogo(ico([{ w: 16, h: 16, data: bmpEntry(16, 16) }]), 'image/x-icon');
    expect(n?.contentType).toBe('image/webp');
    expect(n?.width).toBe(16);
    expect(n?.bytes.subarray(8, 12).toString('ascii')).toBe('WEBP');
  });

  it.runIf(hasSharp())('downsizes big rasters to 256 and rasterises SVG at 256', async () => {
    const big = realPng(600, 400);
    const n = await normalizeLogo(big, 'image/png');
    expect(Math.max(n!.width, n!.height)).toBe(256);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#00f"/></svg>');
    const s = await normalizeLogo(svg, 'image/svg+xml');
    expect(s).toMatchObject({ svg: true, width: 256, height: 256, contentType: 'image/webp' });
  });

  it('is null (not a raw passthrough) for undecodable input', async () => {
    expect(await normalizeLogo(Buffer.from('garbage'), 'image/x-icon')).toBeNull();
  });
});

describe('homepage asset parsing', () => {
  it('collects icon links with sizes, manifest and og:image, absolute', () => {
    const html = `<head>
      <link rel="icon" href="/f16.png" sizes="16x16">
      <link rel="apple-touch-icon" sizes="180x180" href="/apple.png">
      <link rel="mask-icon" href="/mask.svg">
      <link rel="manifest" href="/site.webmanifest">
      <meta property="og:image" content="/share.png"></head>`;
    const r = parseHeadAssets(html, 'https://acme.com/');
    expect(r.iconLinks).toEqual([
      { href: 'https://acme.com/f16.png', size: 16, apple: false },
      { href: 'https://acme.com/apple.png', size: 180, apple: true },
    ]);
    expect(r.manifestUrl).toBe('https://acme.com/site.webmanifest');
    expect(r.ogImage).toBe('https://acme.com/share.png');
  });
});

describe('Wikidata lookup and waterfall (mock fetch)', () => {
  beforeEach(() => clearWikidataCache());
  const safe = async () => {};
  const wdFetch = (calls: string[]): typeof fetch => async (url) => {
    const u = String(url);
    calls.push(u);
    const j = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.includes('wbsearchentities')) return j({ search: [{ id: 'Q1' }, { id: 'Q2' }] });
    const m = /entity=(Q\d+)&property=(P\d+)/.exec(u);
    if (u.includes('wbgetclaims') && m) {
      const val = (v: string) => [{ mainsnak: { datavalue: { value: v } } }];
      const data: Record<string, Record<string, unknown[]>> = {
        Q1: { P856: val('https://other.org/'), P154: val('Wrong.svg') },
        Q2: { P856: val('https://www.acme.com/'), P154: val('Acme logo.svg') },
      };
      return j({ claims: { [m[2]]: data[m[1]]?.[m[2]] || [] } });
    }
    return new Response('nf', { status: 404 });
  };

  it('matches the entity by website host, not by name, and caches per domain', async () => {
    const calls: string[] = [];
    const url = await wikidataLogoUrl('acme', 'acme.com', { fetchFn: wdFetch(calls), assertSafeHost: safe });
    expect(url).toBe('https://commons.wikimedia.org/wiki/Special:FilePath/Acme%20logo.svg');
    await wikidataLogoUrl('acme', 'acme.com', { fetchFn: wdFetch(calls), assertSafeHost: safe });
    expect(calls.length).toBe(4); // search + three claims lookups, once; the second call is served from cache
    expect(await wikidataLogoUrl('acme', 'nomatch.io', { fetchFn: wdFetch([]), assertSafeHost: safe })).toBeNull();
  });

  it('host matching ignores www and allows subdomains', () => {
    expect(hostMatchesDomain('www.acme.com', 'acme.com')).toBe(true);
    expect(hostMatchesDomain('jobs.acme.com', 'acme.com')).toBe(true);
    expect(hostMatchesDomain('acme.com.evil.io', 'acme.com')).toBe(false);
  });

  it.runIf(hasSharp())('prefers the Wikidata SVG over a tiny site favicon and stops there', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#f00"/></svg>';
    const base = wdFetch([]);
    const seen: string[] = [];
    const f: typeof fetch = async (url, init) => {
      const u = String(url);
      seen.push(u);
      if (u.startsWith('https://commons.wikimedia.org/')) return new Response(svg, { status: 200, headers: { 'content-type': 'image/svg+xml' } });
      return base(url, init);
    };
    const r = await fetchLogoForDomain('acme.com', { fetchFn: f, assertSafeHost: safe, companyName: 'acme' });
    expect(r?.via).toBe('wikidata');
    expect(r?.contentType).toBe('image/webp');
    expect(r?.lowRes).toBe(false);
    expect(seen.some((u) => u.includes('acme.com/apple-touch-icon'))).toBe(false);
  });

  it.runIf(hasSharp())('flags a tiny-only result low_res instead of upscaling it', async () => {
    const tiny = realPng(32, 32);
    const f: typeof fetch = async (url) =>
      String(url).includes('favicon') || String(url).includes('apple-touch')
        ? new Response(tiny, { status: 200, headers: { 'content-type': 'image/png' } })
        : new Response('nf', { status: 404 });
    const r = await fetchLogoForDomain('tiny.example', { fetchFn: f, assertSafeHost: safe });
    expect(r?.lowRes).toBe(true);
    expect(r?.width).toBe(32);
  });
});
