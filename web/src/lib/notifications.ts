import type { AppNotification } from './saas/client';

/** What the label above a notification says, by kind. */
export const KIND_LABEL: Record<AppNotification['kind'], string> = { platform: 'Announcement', suggestion: 'Tip', alert: 'Alert' };

/** An in-app path (opens in the SPA) or an https URL (a new tab); anything else is not a link. */
export function linkTarget(link: string | null): { kind: 'path' | 'url'; href: string } | null {
  if (!link) return null;
  if (/^\/(?![/\\])\S*$/.test(link)) return { kind: 'path', href: link };
  try { return new URL(link).protocol === 'https:' ? { kind: 'url', href: link } : null; } catch { return null; }
}

/** The list after one notification was read (`clicked` too when it was opened): what the panel shows before the API answers. */
export function markedRead(list: AppNotification[], id: string, clicked: boolean, now = new Date().toISOString()): AppNotification[] {
  return list.map((n) => (n.id === id ? { ...n, viewed_at: n.viewed_at ?? now, clicked_at: clicked ? n.clicked_at ?? now : n.clicked_at } : n));
}

export const unreadIn = (list: AppNotification[]) => list.filter((n) => !n.viewed_at).length;

/** "3h ago" style; the exact time goes in the tooltip. */
export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
}
