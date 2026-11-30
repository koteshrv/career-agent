/** The repo's star count for the header link: read once a day from GitHub's public API, cached in this browser, never required. */
export const STARS_URL = 'https://api.github.com/repos/koteshrv/career-agent';
export const STARS_KEY = 'careeragent_gh_stars';
export const STARS_TTL_MS = 24 * 60 * 60 * 1000;

/** "950", "1.2k", "12k": a short count for a small button. */
export function starLabel(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1000) return String(Math.floor(n));
  const k = Math.floor(n / 100) / 10;
  return `${k >= 10 ? Math.floor(k) : k}k`;
}

/** The stored `{n, at}` if it is a fresh, sane count; anything else is ignored. */
export function readStars(raw: string | null, now = Date.now()): number | null {
  try {
    const v = JSON.parse(raw ?? 'null') as { n?: unknown; at?: unknown } | null;
    if (typeof v?.n === 'number' && typeof v.at === 'number' && v.n >= 0 && now - v.at < STARS_TTL_MS && v.at <= now) return v.n;
  } catch { /* corrupt entry: fetch again */ }
  return null;
}

/** Fetches the count, remembers it, and resolves null on any failure (offline, rate limit, blocked). */
export async function loadStars(now = Date.now()): Promise<number | null> {
  try {
    const cached = readStars(localStorage.getItem(STARS_KEY), now);
    if (cached !== null) return cached;
  } catch { /* storage blocked: fetch every visit */ }
  try {
    const res = await fetch(STARS_URL, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) return null;
    const n = ((await res.json()) as { stargazers_count?: unknown }).stargazers_count;
    if (typeof n !== 'number' || n < 0) return null;
    try { localStorage.setItem(STARS_KEY, JSON.stringify({ n, at: now })); } catch { /* not remembered */ }
    return n;
  } catch { return null; }
}
