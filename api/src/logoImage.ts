/**
 * Logo image handling (pure apart from sharp): ICO parsing, normalisation to webp, candidate scoring.
 * Every stored logo is webp (never image/x-icon), at most LOGO_OUT_PX on its longest side, never upscaled.
 */

/** Below this shortest side a logo is stored with low_res=true and the endpoint 404s it (web shows a monogram). */
export const LOGO_MIN_PX = 64;
/** At or above this a candidate (or any SVG) ends the waterfall early: no point asking lower tiers. */
export const LOGO_GOOD_PX = 128;
/** Longest side of the stored webp. */
export const LOGO_OUT_PX = 256;
/** Max bytes accepted when downloading a candidate (an SVG/PNG source can be far larger than the 256px output). */
export const LOGO_FETCH_MAX_BYTES = 1024 * 1024;

let sharpModule: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  sharpModule = require('sharp');
} catch {}
export const hasSharp = (): boolean => sharpModule !== null;

export interface IcoImage { width: number; height: number; kind: 'png' | 'bmp'; data: Buffer }

export function isIco(b: Buffer): boolean {
  return b.length >= 6 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0;
}

/** Largest image embedded in an ICO: PNG entries as-is, 32-bit BMP (DIB) entries as raw BGRA. Others are skipped. */
export function icoLargestImage(b: Buffer): IcoImage | null {
  if (!isIco(b)) return null;
  const count = b.readUInt16LE(4);
  let best: IcoImage | null = null;
  for (let i = 0; i < count && 6 + i * 16 + 16 <= b.length; i++) {
    const o = 6 + i * 16;
    const size = b.readUInt32LE(o + 8);
    const off = b.readUInt32LE(o + 12);
    if (off + size > b.length || size < 8) continue;
    const data = b.subarray(off, off + size);
    let cand: IcoImage | null = null;
    if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47 && data.length >= 24) {
      cand = { width: data.readUInt32BE(16), height: data.readUInt32BE(20), kind: 'png', data };
    } else if (data.readUInt32LE(0) >= 40 && data.length >= 40 && data.readUInt16LE(14) === 32 && data.readUInt32LE(16) === 0) {
      const w = data.readInt32LE(4);
      const h = Math.abs(data.readInt32LE(8)) / 2; // DIB height counts the AND mask too
      if (w > 0 && h > 0 && data.length >= 40 + w * h * 4) {
        // bottom-up BGRA -> top-down RGBA
        const px = Buffer.alloc(w * h * 4);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const s = 40 + ((h - 1 - y) * w + x) * 4;
            const d = (y * w + x) * 4;
            px[d] = data[s + 2]; px[d + 1] = data[s + 1]; px[d + 2] = data[s]; px[d + 3] = data[s + 3];
          }
        }
        cand = { width: w, height: h, kind: 'bmp', data: px };
      }
    }
    if (cand && cand.width > 0 && cand.height > 0 && (!best || cand.width * cand.height > best.width * best.height)) best = cand;
  }
  return best;
}

export interface NormalizedLogo { bytes: Buffer; contentType: 'image/webp'; width: number; height: number; svg: boolean }

function looksSvg(b: Buffer, ct?: string | null): boolean {
  if ((ct || '').toLowerCase().includes('svg')) return true;
  const head = b.toString('utf8', 0, Math.min(b.length, 2048)).toLowerCase();
  return head.includes('<svg');
}

/** Decode anything sharp (or our ICO parser) can read and re-encode as webp <= LOGO_OUT_PX; null when undecodable or sharp is missing. */
export async function normalizeLogo(raw: Buffer, contentType?: string | null): Promise<NormalizedLogo | null> {
  if (!sharpModule || raw.length === 0) return null;
  try {
    let input: Buffer = raw;
    let opts: any = {};
    const svg = looksSvg(raw, contentType);
    if (isIco(raw)) {
      const ico = icoLargestImage(raw);
      if (!ico) return null;
      input = ico.data;
      if (ico.kind === 'bmp') opts = { raw: { width: ico.width, height: ico.height, channels: 4 } };
    } else if (svg) {
      opts = { density: 300 }; // rasterise at high density, then fit to LOGO_OUT_PX
    }
    let img = sharpModule(input, opts).resize(LOGO_OUT_PX, LOGO_OUT_PX, { fit: 'inside', withoutEnlargement: !svg });
    // blank / single-colour placeholder (transparent or one flat colour, alpha included) is not a logo
    if (!svg && !isIco(raw)) {
      const st = await sharpModule(input, opts).stats();
      const m = await sharpModule(input, opts).metadata();
      if (Math.min(m.width || 0, m.height || 0) >= 8 && st.channels.every((c: any) => c.stdev < 1)) return null;
    }
    img = img.webp({ quality: 90 });
    const { data, info } = await img.toBuffer({ resolveWithObject: true });
    return { bytes: data, contentType: 'image/webp', width: info.width, height: info.height, svg };
  } catch {
    return null;
  }
}

/** Where a candidate came from, best first. Ties in score go to the lower tier. */
export const LOGO_TIERS = ['override', 'wikidata', 'simpleicons', 'site', 'google'] as const;
export type LogoTier = (typeof LOGO_TIERS)[number];

export interface LogoCandidate { tier: LogoTier; width: number; height: number; svg: boolean }

/** Real decoded size of the shortest side; an SVG counts as a full LOGO_OUT_PX render. */
export function candidateScore(c: Pick<LogoCandidate, 'width' | 'height' | 'svg'>): number {
  return c.svg ? LOGO_OUT_PX : Math.min(c.width, c.height);
}

/** Highest score wins; equal scores go to the higher-ranked tier. */
export function pickBest<T extends LogoCandidate>(cands: T[]): T | null {
  let best: T | null = null;
  for (const c of cands) {
    if (!best) { best = c; continue; }
    const d = candidateScore(c) - candidateScore(best);
    if (d > 0 || (d === 0 && LOGO_TIERS.indexOf(c.tier) < LOGO_TIERS.indexOf(best.tier))) best = c;
  }
  return best;
}

/** True when asking further (lower) tiers cannot improve things enough to be worth a request. */
export const isGoodEnough = (c: Pick<LogoCandidate, 'width' | 'height' | 'svg'>): boolean => candidateScore(c) >= LOGO_GOOD_PX;

export const isLowRes = (c: Pick<LogoCandidate, 'width' | 'height' | 'svg'>): boolean => candidateScore(c) < LOGO_MIN_PX;

/** Square-ish only: an og:image share card (1200x630) is not a logo. */
export const isSquareish = (w: number, h: number): boolean => w > 0 && h > 0 && w / h >= 0.75 && w / h <= 1.34;

/** Largest edge from a `sizes="16x16 32x32"` attribute (`any` -> 0, i.e. unknown). */
export function maxDeclaredSize(sizes?: string | null): number {
  let m = 0;
  for (const t of (sizes || '').toLowerCase().split(/\s+/)) {
    const x = /^(\d+)x(\d+)$/.exec(t);
    if (x) m = Math.max(m, Math.min(+x[1], +x[2]));
  }
  return m;
}
