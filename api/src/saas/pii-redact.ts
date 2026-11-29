/**
 * PII redaction for text sent to an external LLM provider. Pure: no I/O, no logging.
 * redactPii swaps emails, phone numbers, street-address lines, LinkedIn/GitHub/personal-site URLs and (when given) the
 * candidate's full name for stable placeholders ([EMAIL], [EMAIL_2], [PHONE], [LINKEDIN], [GITHUB], [URL], [ADDRESS],
 * [NAME]); restorePii puts the originals back into the model's output.
 *
 * Conservative on purpose: a miss only leaks what the user already pasted, a false hit corrupts their content. So
 * years, year ranges, dates, salaries and ordinary numbers are never touched (see looksLikePhone), and only a
 * multi-word name is replaced, never a bare first name.
 */

export type PiiMap = Record<string, string>;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const LINKEDIN_RE = /(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/[^\s<>"')\]]+/gi;
const GITHUB_RE = /(?:https?:\/\/)?(?:www\.)?github\.com\/[^\s<>"')\]]+|(?:https?:\/\/)?[a-z0-9-]+\.github\.io(?:\/[^\s<>"')\]]*)?/gi;
// Free personal hosting / portfolio platforms; a company's own domain is left alone.
const SITE_RE = /(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9-]+\.(?:netlify\.app|vercel\.app|pages\.dev|web\.app|herokuapp\.com|wordpress\.com|about\.me|carrd\.co|notion\.site|webflow\.io|medium\.com|dev\.to|hashnode\.dev)|(?:medium\.com|dev\.to|about\.me|leetcode\.com|kaggle\.com|stackoverflow\.com\/users|twitter\.com|x\.com|instagram\.com|facebook\.com)\/[^\s<>"')\]]+)(?:\/[^\s<>"')\]]*)?/gi;
// A digit run with phone separators (space . - parens); validated in looksLikePhone.
const PHONE_RE = /(?<![\w$₹€£.,+/-])\+?\(?\d[\d (). -]{6,20}\d(?![\w%,]|\.\d|\/)/g;
const STREET_WORDS = 'Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Boulevard|Blvd|Nagar|Layout|Colony|Sector|Cross Road|Main Road';
// A line that starts with a house number and carries a street word; or an explicit "Address:" line.
const ADDRESS_RE = new RegExp(
  `^([ \\t•*-]*)((?:(?:Address|Addr)[ \\t]*[:\\-][^\\n]{5,150})|(?:(?:No\\.?|#|Flat|Apt)?[ \\t]*\\d{1,5}[A-Za-z]?(?:[, \\t/-]+[A-Za-z0-9.'#-]+){1,7}?[, \\t]+(?:${STREET_WORDS})\\b\\.?[^\\n]{0,80}))$`,
  'gim'
);

const YEAR = /^(?:19|20)\d\d$/;

/** Only a plausible phone number: 10-15 digits, short groups, and not a date, year range or amount. */
function looksLikePhone(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  const plus = raw.startsWith('+');
  if (digits.length < (plus ? 8 : 10) || digits.length > 15) return false;
  const groups = raw.split(/[^\d]+/).filter(Boolean);
  if (groups.filter((g) => YEAR.test(g)).length >= 2) return false; // 2018 2019 2020, 2019-2023
  if (/\b(?:19|20)\d\d[-./]\d{1,2}[-./]\d{1,2}\b|\b\d{1,2}[-./]\d{1,2}[-./](?:19|20)?\d\d\b/.test(raw)) return false; // dates
  if (groups.length === 1) return plus ? true : /^[6-9]\d{9}$/.test(digits); // bare 10 digits: an Indian mobile
  if (groups.some((g) => g.length > 5) && !plus) return false; // 1500000 2000000
  if (!plus && !raw.includes('(') && groups.length > 5) return false;
  return true;
}

/** Full name from a client-supplied profile/resume object: name | fullName | full_name | firstName + lastName. */
export function namesOf(...sources: unknown[]): string[] {
  const out: string[] = [];
  for (const s of sources) {
    if (!s || typeof s !== 'object') continue;
    const o = s as Record<string, unknown>;
    const pick = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).trim() : '');
    const full = pick('fullName') || pick('full_name') || pick('name') || [pick('firstName') || pick('first_name'), pick('lastName') || pick('last_name')].filter(Boolean).join(' ');
    if (full) out.push(full);
  }
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function redactPii(text: string, opts: { names?: string[] } = {}): { text: string; map: PiiMap } {
  const map: PiiMap = {};
  const byValue = new Map<string, string>();
  const counts: Record<string, number> = {};
  const put = (kind: string, value: string) => {
    const key = `${kind}\0${value.toLowerCase().replace(/\s+/g, ' ')}`;
    let ph = byValue.get(key);
    if (!ph) {
      const n = (counts[kind] = (counts[kind] ?? 0) + 1);
      ph = n === 1 ? `[${kind}]` : `[${kind}_${n}]`;
      byValue.set(key, ph);
      map[ph] = value;
    }
    return ph;
  };
  const sub = (s: string, re: RegExp, kind: string) => s.replace(re, (m) => put(kind, m));
  // Trailing sentence punctuation stays outside the placeholder.
  const subUrl = (s: string, re: RegExp, kind: string) => s.replace(re, (m) => {
    const tail = /[.,;:!?]+$/.exec(m)?.[0] ?? '';
    return put(kind, tail ? m.slice(0, -tail.length) : m) + tail;
  });

  let t = sub(text, EMAIL_RE, 'EMAIL');
  t = subUrl(t, LINKEDIN_RE, 'LINKEDIN');
  t = subUrl(t, GITHUB_RE, 'GITHUB');
  t = subUrl(t, SITE_RE, 'URL');
  for (const name of opts.names ?? []) {
    const words = name.trim().split(/\s+/);
    if (words.length < 2 || name.trim().length < 5) continue;
    t = t.replace(new RegExp(`(?<![\\w])${words.map(escapeRe).join('\\s+')}(?![\\w])`, 'gi'), (m) => put('NAME', m));
  }
  t = t.replace(PHONE_RE, (m) => (looksLikePhone(m) ? put('PHONE', m) : m));
  t = t.replace(ADDRESS_RE, (_m, lead: string, body: string) => lead + put('ADDRESS', body));
  return { text: t, map };
}

const PLACEHOLDER_RE = /\[(?:EMAIL|PHONE|LINKEDIN|GITHUB|URL|ADDRESS|NAME)(?:_\d+)?\]/g;

/** Puts originals back. `json: true` escapes them for insertion inside a JSON string (the model's reply is JSON). */
export function restorePii(text: string, map: PiiMap, opts: { json?: boolean } = {}): string {
  if (!Object.keys(map).length) return text;
  return text.replace(PLACEHOLDER_RE, (ph) => {
    const v = map[ph];
    if (v === undefined) return ph;
    return opts.json ? JSON.stringify(v).slice(1, -1) : v;
  });
}
