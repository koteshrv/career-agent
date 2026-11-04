import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { API_BASE_URL } from '../lib/api';

interface Banner { id: string; text: string; severity: 'info' | 'warning'; link: { href: string; label: string } | null }
const KEY = 'careeragent-banner-dismissed';
const read = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const isPath = (h: string) => /^\/(?![/\\])\S*$/.test(h);
const isHttps = (h: string) => { try { return new URL(h).protocol === 'https:'; } catch { return false; } };

/**
 * The owner's site-wide notice (GET /v1/announcement, set in the admin). Fetched after first paint and silent on any
 * failure; dismissal is remembered per banner id, so a changed banner shows again.
 */
export function AnnouncementBanner() {
  const [banner, setBanner] = useState<Banner | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    const go = () => fetch(`${API_BASE_URL}/v1/announcement`, { signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: Banner | null) => { if (b && typeof b.id === 'string' && typeof b.text === 'string' && b.id !== read()) setBanner(b); })
      .catch(() => {});
    const idle = (window as { requestIdleCallback?: (f: () => void) => number }).requestIdleCallback;
    const t = idle ? idle(go) : window.setTimeout(go, 300);
    return () => { ctl.abort(); if (!idle) window.clearTimeout(t); };
  }, []);
  if (!banner) return null;
  const warn = banner.severity === 'warning';
  const link = banner.link && (isPath(banner.link.href) ? (
    <Link to={banner.link.href} className="font-medium underline underline-offset-4">{banner.link.label}</Link>
  ) : isHttps(banner.link.href) ? (
    <a href={banner.link.href} target="_blank" rel="noreferrer noopener" className="font-medium underline underline-offset-4">{banner.link.label}</a>
  ) : null);
  return (
    <div role="status" className="relative z-30 flex shrink-0 items-center gap-2 border-b border-border bg-muted px-4 py-1.5 text-sm text-foreground sm:px-8">
      {/* Severity marker, no hue: a ring for info, a solid square for a warning. */}
      <span aria-hidden className={warn ? 'size-2 shrink-0 bg-foreground' : 'size-2 shrink-0 rounded-full border border-foreground'} />
      <p className="min-w-0 flex-1 break-words">
        <span className="sr-only">{warn ? 'Warning: ' : 'Notice: '}</span>
        {banner.text} {link}
      </p>
      <button
        type="button" aria-label="Dismiss announcement"
        onClick={() => { try { localStorage.setItem(KEY, banner.id); } catch { /* private mode: it shows again next visit */ } setBanner(null); }}
        className="-mr-2 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-xs text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
      >
        <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M4 4l8 8M12 4l-8 8" /></svg>
      </button>
    </div>
  );
}
