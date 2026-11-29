// Shared User-Agent string, so every caller advertises the same identifier
// instead of a hand-copied one that drifts stale or diverges per file (past
// variants: career-agent/1.3, career-agent/1.0, career-agent-seeds/1.0,
// career-agent-liveness/1.0 — no known reason for the distinct identifiers,
// treated as copy-paste drift, not intentional server-side traffic splitting).
//
// The trailing /1.0 is a UA-format version, bumped by hand only if this
// identifier's shape changes (same convention as Googlebot/2.1, bingbot/2.0)
// — it is NOT the package.json release version. A UA that moved on every
// release would be an unintended variable in every provider's fingerprint,
// introduced without anyone deciding it should be there. Pin it.

// CAREERAGENT_USER_AGENT replaces it for a whole process: the self-host crawler (selfhost_runner.py) sets
// CareerAgent-selfhost/<version>, so a board owner can tell a person's own install apart from the hosted pipeline.
export const DEFAULT_USER_AGENT = process.env.CAREERAGENT_USER_AGENT
  || 'Mozilla/5.0 (compatible; career-agent/1.0; +https://github.com/koteshrv/career-agent)';

// Self-host mode (CAREERAGENT_USER_AGENT set): EVERY request identifies the crawler, including the providers and JD
// rules that ask for a browser identity below; providers/_http.mjs also overrides any user-agent header a caller sets.
// CRAWL_BROWSER_UA=1 gives those callers their browser identity back (the user's own responsibility). Unset in the
// hosted pipeline: null, nothing changes.
export const FORCED_USER_AGENT = process.env.CAREERAGENT_USER_AGENT && process.env.CRAWL_BROWSER_UA !== '1'
  ? process.env.CAREERAGENT_USER_AGENT : null;

/**
 * Browser-like User-Agent for callers that must clear WAF/CDN bot management
 * blocking the plain career-agent UA outright (seen live: Glints' firewall,
 * Geico's Cloudflare-gated Workday tenant). Shared so every caller working
 * around such a block bumps one constant instead of drifting Chrome versions
 * independently per file.
 */
export const BROWSER_LIKE_USER_AGENT = FORCED_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';

/**
 * macOS browser User-Agent for providers whose WAF rejects the shared Windows
 * browser signature. Kept next to the other shared identities so another
 * provider does not grow a private copy when it encounters the same rule.
 */
export const MACOS_BROWSER_LIKE_USER_AGENT = FORCED_USER_AGENT ||
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
