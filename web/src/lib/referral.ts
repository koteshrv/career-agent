/**
 * Invite links ("give 20, get 20", career-agent-api src/saas/referrals.ts): `?ref=<code>` on any page is kept in
 * localStorage for 30 days and taken out of the address bar. After the sign-in that creates the account, AuthContext
 * posts it to /v1/referrals/claim, the same route for an email code, Google and GitHub.
 */
const KEY = 'ca_ref';
const TTL_MS = 30 * 86_400_000;
const CODE_RE = /^[0-9a-z]{7,8}$/i;

/** The code in a stored `ca_ref` value, or null when absent, malformed or older than 30 days. */
export function parseStoredRef(raw: string | null, now = Date.now()): string | null {
  try {
    const v = JSON.parse(raw ?? 'null') as { code?: unknown; at?: unknown } | null;
    return v && typeof v.code === 'string' && CODE_RE.test(v.code) && typeof v.at === 'number' && now - v.at < TTL_MS
      ? v.code.toLowerCase()
      : null;
  } catch {
    return null;
  }
}

export function pendingRef(): string | null {
  try {
    return parseStoredRef(localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

export function clearRef(): void {
  try { localStorage.removeItem(KEY); } catch { /* storage blocked: nothing kept either */ }
}

/** Keeps a valid ?ref= (a newer link replaces an older one) and removes it from the URL. */
export function captureRef(): void {
  const url = new URL(window.location.href);
  const code = url.searchParams.get('ref');
  if (code === null) return;
  if (CODE_RE.test(code)) {
    try { localStorage.setItem(KEY, JSON.stringify({ code: code.toLowerCase(), at: Date.now() })); } catch { /* storage blocked */ }
  }
  url.searchParams.delete('ref');
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}

/** The API only rewards accounts under a day old, so an older one never posts its code. */
export const isNewAccount = (createdAt: string, now = Date.now()) => now - new Date(createdAt).getTime() < 86_400_000;

/** Share targets for an invite link. */
export function shareLinks(url: string, text: string) {
  const u = encodeURIComponent(url);
  return {
    whatsapp: `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`,
    linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${u}`,
    x: `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${u}`,
  };
}
