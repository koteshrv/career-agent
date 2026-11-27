// @ts-check
// Shared helper module for Indian Government / PSU / Bank recruitment notice providers.
// Provides polite pacing (3-5s), 15 MB PDF size capping, SHA256 disk caching,
// and pdftotext extraction with graceful fallback.
// Prefixed with '_' so _registry.mjs ignores it as a provider plugin.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import https from 'node:https';
import http from 'node:http';
import { parseIndianDate } from './_india-gov.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

import { DEFAULT_USER_AGENT } from '../user-agent.mjs';  // was a copy of the same string; shared so CAREERAGENT_USER_AGENT reaches the direct https.get calls
export { DEFAULT_USER_AGENT };
export const MAX_PDF_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB ceiling
export const DEFAULT_PACE_MIN_MS = 3000; // 3 seconds minimum pace
export const DEFAULT_PACE_MAX_MS = 5000; // 5 seconds maximum pace

const CACHE_DIR = path.resolve(__dirname, '../../.data/pdf_cache');

/**
 * Ensures cache directory exists.
 */
function ensureCacheDir() {
  if (!existsSync(CACHE_DIR)) {
    try {
      mkdirSync(CACHE_DIR, { recursive: true });
    } catch {
      // Ignore directory creation error (e.g. read-only environment)
    }
  }
}

/**
 * Polite pacing helper: waits 3-5 seconds between requests.
 * @param {any} ctx
 * @param {number} [minMs]
 * @param {number} [maxMs]
 */
export async function pace(ctx, minMs = DEFAULT_PACE_MIN_MS, maxMs = DEFAULT_PACE_MAX_MS) {
  const delay = Math.floor(minMs + Math.random() * (maxMs - minMs));
  if (typeof ctx?.sleep === 'function') {
    await ctx.sleep(delay);
  } else {
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

/**
 * Computes deterministic SHA256 hash for a URL.
 * @param {string} url
 */
export function urlHash(url) {
  return createHash('sha256').update(String(url || '').trim()).digest('hex');
}

/**
 * Extracts notice text from a PDF buffer using pdftotext.
 * Returns empty string if pdftotext is missing or extraction fails.
 * @param {Buffer} buffer
 * @returns {string}
 */
export function extractTextFromPdfBuffer(buffer) {
  if (!buffer || buffer.length === 0) return '';
  const tempPath = path.join(tmpdir(), `notice-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  try {
    writeFileSync(tempPath, buffer);
    const stdout = execFileSync('pdftotext', ['-layout', tempPath, '-'], {
      timeout: 20_000,
      maxBuffer: 10 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    return stdout.toString('utf-8').replace(/\x00/g, ' ').replace(/\s+/g, ' ').trim();
  } catch (err) {
    return '';
  } finally {
    try {
      if (existsSync(tempPath)) unlinkSync(tempPath);
    } catch {}
  }
}

/**
 * Downloads a PDF buffer with 15 MB size capping and polite headers.
 * Uses native http/https to handle TLS differences cleanly.
 * @param {string} url
 * @param {number} [maxBytes]
 * @returns {Promise<{ buffer?: Buffer, sizeBytes: number, error?: string }>}
 */
export function downloadPdfWithCap(url, maxBytes = MAX_PDF_SIZE_BYTES) {
  return new Promise((resolve) => {
    try {
      const parsedUrl = new URL(url);
      const transport = parsedUrl.protocol === 'https:' ? https : http;

      const req = transport.get(
        parsedUrl,
        {
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            Accept: 'application/pdf,application/octet-stream,*/*;q=0.8',
          },
          signal: AbortSignal.timeout(15_000),
        },
        (res) => {
          // Handle redirects (up to 3 hops)
          if (res.statusCode && [301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
            try {
              const redirectUrl = new URL(res.headers.location, url).href;
              req.destroy();
              return resolve(downloadPdfWithCap(redirectUrl, maxBytes));
            } catch {
              return resolve({ sizeBytes: 0, error: `Invalid redirect location: ${res.headers.location}` });
            }
          }

          if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
            req.destroy();
            return resolve({ sizeBytes: 0, error: `HTTP ${res.statusCode}` });
          }

          const contentLength = Number(res.headers['content-length']);
          if (contentLength > maxBytes) {
            req.destroy();
            return resolve({ sizeBytes: contentLength, error: `PDF size ${contentLength} exceeds cap ${maxBytes}` });
          }

          const chunks = [];
          let totalBytes = 0;

          res.on('data', (chunk) => {
            totalBytes += chunk.length;
            if (totalBytes > maxBytes) {
              req.destroy();
              return resolve({ sizeBytes: totalBytes, error: `PDF download exceeded cap of ${maxBytes} bytes` });
            }
            chunks.push(chunk);
          });

          res.on('end', () => {
            resolve({ buffer: Buffer.concat(chunks), sizeBytes: totalBytes });
          });

          res.on('error', (err) => {
            resolve({ sizeBytes: totalBytes, error: err.message });
          });
        }
      );

      req.on('timeout', () => {
        req.destroy();
        resolve({ sizeBytes: 0, error: 'Connection timeout' });
      });

      req.on('error', (err) => {
        resolve({ sizeBytes: 0, error: err.message });
      });
    } catch (err) {
      resolve({ sizeBytes: 0, error: err.message });
    }
  });
}

/**
 * Extracts number of posts/vacancies from text and title.
 * @param {string} title
 * @param {string} [text]
 * @returns {number | undefined}
 */
export function extractPostsCount(title, text = '') {
  const combined = `${title || ''} ${(text || '').slice(0, 10_000)}`;

  // e.g. "Total Vacancies: 50", "No. of Posts: 12", "Vacancies: 120"
  const m1 = combined.match(/\b(?:total\s+)?(?:no\.?\s*of\s*posts?|no\.?\s*of\s*vacanc(?:ies|y)|vacanc(?:ies|y))\s*[:=-]?\s*(\d{1,6})\b/i);
  if (m1) {
    const num = Number(m1[1]);
    if (num > 0 && num < 1_000_000) return num;
  }

  // e.g. "50 posts", "12 vacancies", "50 specialist cadre officers", "filling up 06 (six) posts"
  const m2 = combined.match(/\b(?:filling\s+up\s+)?(\d{1,6})\s+(?:\([a-zA-Z\s]+\)\s+)?(?:[a-zA-Z\s]{0,60}?\b)?(?:posts?|vacanc(?:ies|y)|officers?|positions?|candidates?)\b/i);
  if (m2) {
    const num = Number(m2[1]);
    if (num > 0 && num < 1_000_000) return num;
  }

  return undefined;
}

/**
 * Extracts closing / last date from text.
 * @param {string} text
 * @returns {number | undefined}
 */
export function extractDeadlineFromText(text) {
  if (!text) return undefined;
  // Look for "last date", "closing date", "apply on or before"
  const m = text.match(/\b(?:last\s+date|closing\s+date|submission\s+upto|apply\s+before|upto)\D{0,30}?(\d{1,2}[-./]\d{1,2}[-./]\d{4}|\d{1,2}[- ](?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[- ,]+\d{4})/i);
  if (m) {
    const parsed = parseIndianDate(m[1]);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

/**
 * Gets cached PDF extraction result or fetches and caches it.
 * @param {string} pdfUrl
 * @param {any} ctx
 * @param {object} [opts]
 * @param {string} [opts.title]
 * @param {boolean} [opts.skipPacing]
 * @returns {Promise<{ text: string, postsCount?: number, deadline?: number, cached: boolean }>}
 */
export async function getPdfNoticeText(pdfUrl, ctx, opts = {}) {
  if (!pdfUrl) return { text: '', cached: false };

  ensureCacheDir();
  const hash = urlHash(pdfUrl);
  const cachePath = path.join(CACHE_DIR, `${hash}.json`);

  if (existsSync(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
      return {
        text: cached.text || '',
        postsCount: cached.postsCount,
        deadline: cached.deadline,
        cached: true,
      };
    } catch {
      // In case of corrupt cache file, re-download
    }
  }

  // Probe mode skips full PDF download
  if (Number(ctx?.maxPages) > 0) {
    return { text: '', cached: false };
  }

  if (!opts.skipPacing) {
    await pace(ctx);
  }

  const { buffer, sizeBytes, error } = await downloadPdfWithCap(pdfUrl);
  if (error || !buffer) {
    return { text: '', cached: false };
  }

  const text = extractTextFromPdfBuffer(buffer);
  const postsCount = extractPostsCount(opts.title || '', text);
  const deadline = extractDeadlineFromText(text);

  const entry = {
    url: pdfUrl,
    hash,
    sizeBytes,
    extractedAt: Date.now(),
    text,
    postsCount,
    deadline,
  };

  try {
    writeFileSync(cachePath, JSON.stringify(entry), 'utf8');
  } catch {}

  return {
    text,
    postsCount,
    deadline,
    cached: false,
  };
}
