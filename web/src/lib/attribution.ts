/**
 * Where a visit came from, for the owner's Sources table: ?utm_source / utm_medium / utm_campaign (a link the owner tagged),
 * else the referring site's hostname. Short scalar strings only: no full URL, path or query is ever sent (the API scrubs them too).
 */
const clean = (v: string | null) => (v ? v.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) : undefined);

export function visitSource(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const q = new URL(window.location.href).searchParams;
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign']) {
      const v = clean(q.get(k));
      if (v) out[k] = v;
    }
    if (document.referrer) {
      const host = new URL(document.referrer).hostname.replace(/^www\./, '');
      if (host && host !== window.location.hostname) out.ref_host = clean(host)!;
    }
  } catch { /* bad URL or referrer */ }
  return out;
}
