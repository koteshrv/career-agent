/**
 * The Android share sheet (manifest share_target, GET /share?title&text&url) hands us whatever the sharing app chose.
 * LinkedIn and Naukri usually put the link inside `text` with a line about the job, Chrome sends the page title and URL.
 */

const TRACKING_PARAM_KEYS = new Set(['gh_src', 'source', 'ref', 'refid', 'trackingid']);
const isTrackingParam = (key: string) => key.toLowerCase().startsWith('utm_') || TRACKING_PARAM_KEYS.has(key.toLowerCase());

/** The URL form a job's identity is hashed from: a port of canonicalizeJobUrl in career-agent-api (test/fingerprint-vectors.json). */
export function canonicalJobUrl(url: string): string {
  let s = url.trim();
  if (!s) return '';
  const hash = s.indexOf('#');
  const fragment = hash >= 0 ? s.slice(hash + 1) : '';
  if (hash >= 0) s = s.slice(0, hash);
  const qmark = s.indexOf('?');
  const query = qmark >= 0 ? s.slice(qmark + 1) : '';
  if (qmark >= 0) s = s.slice(0, qmark);
  const m = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*)([\s\S]*)$/.exec(s);
  let out = (m ? m[1].toLowerCase() + m[2] : s).replace(/\/+$/, '');
  const kept = query.split('&').filter((p) => p !== '' && !isTrackingParam(p.split('=')[0]));
  if (kept.length) out += '?' + kept.join('&');
  if (fragment.includes('/')) out += '#' + fragment;
  return out;
}

/** sha256 hex of the canonical URL: the index's job_fingerprint. */
export async function jobFingerprint(url: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJobUrl(url)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const URL_RE = /https?:\/\/[^\s<>"']+/gi;

/** The first http(s) URL in `s`, without the sentence punctuation that follows it. */
export function firstUrl(s: string): string {
  const m = s.match(URL_RE);
  return m ? m[0].replace(/[).,;:!?'"\]]+$/, '') : '';
}

function httpUrl(s: string): string {
  try {
    const u = new URL(s.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
  } catch {
    return '';
  }
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s"'“”:–—-]+|[\s"'“”.,:;!–—-]+$/g, '').slice(0, 200);

/** Title and company from one line of share text or a page title; empty strings when it says neither. */
function parseLine(raw: string): { title: string; company: string } {
  let s = raw.replace(URL_RE, ' ').replace(/\s+/g, ' ').trim();
  // Site suffixes on page titles: "… | LinkedIn", "… - Naukri.com".
  s = s.replace(/\s*[|–—-]\s*(linkedin|naukri(\.com)?|indeed(\.com)?)\s*$/i, '').replace(/\s*\b(apply (here|now)|click here)\b.*$/i, '');
  // LinkedIn page title: "Acme hiring Senior Engineer in Bengaluru, Karnataka, India".
  let m = /^(.+?) hiring (.+?)(?: in .+)?$/i.exec(s);
  if (m) return { company: tidy(m[1]), title: tidy(m[2]) };
  // LinkedIn app: "Check out this job at Acme: Senior Engineer".
  m = /\bjob (?:at|with) (.+?):\s*(.+)$/i.exec(s);
  if (m) return { company: tidy(m[1]), title: tidy(m[2]) };
  s = s
    .replace(/^(hi|hey|hello)\b[,!]?\s*/i, '')
    .replace(/^(?:(?:please )?(?:check out|have a look at|look at|see)|i (?:found|came across|am interested in|'m interested in)|sharing)\s+(?:this|a)\s+(?:job|opening|role|position)(?:\s+(?:on|from)\s+\S+)?\s*[:–—-]?\s*/i, '');
  m = /^(.+?)\s+at\s+(.+)$/i.exec(s);
  if (m) return { title: tidy(m[1]), company: tidy(m[2]) };
  m = /^(.+?)\s+[|–—-]\s+(.+?)(?:\s+[|–—-]\s+.*)?$/.exec(s);
  if (m) return { title: tidy(m[1]), company: tidy(m[2]) };
  return { title: tidy(s), company: '' };
}

export interface SharedJob {
  url: string;
  title: string;
  company: string;
}

/** What a share is about. `url` is '' when nothing shared is an http(s) link. */
export function parseShare(p: { title?: string | null; text?: string | null; url?: string | null }): SharedJob {
  const text = p.text ?? '';
  const title = p.title ?? '';
  const url = httpUrl(p.url ?? '') || httpUrl(firstUrl(text)) || httpUrl(firstUrl(title));
  const fromText = parseLine(text);
  const fromTitle = parseLine(title);
  // Prefer whichever names a company; the text first, since the apps write it about the job and a title may be the app's name.
  const best = fromText.company ? fromText : fromTitle.company ? fromTitle : fromText.title ? fromText : fromTitle;
  let host = '';
  try { host = url ? new URL(url).hostname.replace(/^www\./, '') : ''; } catch { /* no URL */ }
  return { url, title: best.title || (host ? `Job on ${host}` : 'Shared job'), company: best.company || host };
}
