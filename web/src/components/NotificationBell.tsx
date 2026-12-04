import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, Check, CheckCheck, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useNotifications, usePushKey, useUnreadNotifications } from '../lib/saas/hooks';
import { currentSubscription, enablePush, pushSupported } from '../lib/push';
import { useToast } from './ui/toast';
import { saas, type AppNotification } from '../lib/saas/client';
import { KIND_LABEL, linkTarget, markedRead, timeAgo, unreadIn } from '../lib/notifications';
import { cn } from '../lib/utils';
import { IconButton } from './ui/icon-button';
import { Popover } from './ui/popover';

/**
 * Header bell for a signed-in user: unread badge (polled once a minute) and a panel of notifications, newest first. Opening an
 * item with a link counts as a click and goes there; the check marks one read, "Mark all read" the lot. Shown on an older
 * API (404) as nothing; the same component serves self-hosted mode (local notifications, no admin broadcast).
 */
export function NotificationBell() {
  const { session } = useAuth();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const toast = useToast();
  const count = useUnreadNotifications();
  const list = useNotifications(open);
  const pushKey = usePushKey();
  const [pushDismissed, setPushDismissed] = useState(() => {
    try { return localStorage.getItem('careeragent_push_prompt_dismissed') === '1'; } catch { return false; }
  });
  const [pushBusy, setPushBusy] = useState(false);
  const [pushReady, setPushReady] = useState(false);
  const canOfferPush = Boolean(
    session && pushSupported() && pushKey.data?.publicKey && !pushDismissed && !pushReady &&
    typeof Notification !== 'undefined' && Notification.permission === 'default'
  );
  if (!session || count.error) return null;
  if (!count.data) return <span className="size-8 max-sm:size-10" aria-hidden="true" />;

  const items = list.data?.notifications;
  const unread = list.data ? unreadIn(list.data.notifications) : count.data.unread;
  const sync = (next: AppNotification[]) => {
    void list.mutate({ notifications: next, unread: unreadIn(next) }, { revalidate: false });
    void count.mutate({ unread: unreadIn(next) }, { revalidate: false });
  };
  const read = (n: AppNotification, clicked: boolean) => {
    if (items && (!n.viewed_at || (clicked && !n.clicked_at))) sync(markedRead(items, n.id, clicked));
    if (!n.viewed_at || (clicked && !n.clicked_at)) saas().markNotification(n.id, clicked ? 'clicked' : 'viewed').catch(() => { void list.mutate(); void count.mutate(); });
  };
  const openItem = (n: AppNotification) => {
    const target = linkTarget(n.link);
    read(n, !!target);
    if (!target) return;
    setOpen(false);
    if (target.kind === 'path') navigate(target.href);
    else window.open(target.href, '_blank', 'noopener,noreferrer');
  };
  const readAll = () => {
    if (items) sync(items.map((n) => ({ ...n, viewed_at: n.viewed_at ?? new Date().toISOString() })));
    saas().markAllNotificationsRead().catch(() => { void list.mutate(); void count.mutate(); });
  };
  const shown = count.data.unread;

  return (
    <div ref={anchor} className="relative">
      <IconButton
        label={shown > 0 ? `Notifications, ${shown} unread` : 'Notifications'}
        size="sm"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((o) => !o)}
        className={cn('text-foreground', open && 'bg-muted')}
      >
        <Bell aria-hidden="true" strokeWidth={1.75} className="!size-[19px]" />
        {shown > 0 && (
          <span aria-hidden="true" className="absolute right-0.5 top-0.5 max-sm:right-1.5 max-sm:top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium leading-none text-primary-foreground tabular-nums">
            {shown > 99 ? '99+' : shown}
          </span>
        )}
      </IconButton>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchor}
        // Phones: the panel spans the screen under the header; wider: anchored under the bell.
        className="w-[24rem] p-0 max-sm:fixed max-sm:inset-x-4 max-sm:top-[4.25rem] max-sm:mt-0 max-sm:w-auto"
      >
        <section aria-label="Notifications">
          <header className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
            <h2 className="text-sm font-medium text-foreground">Notifications</h2>
            <button
              type="button"
              onClick={readAll}
              disabled={unread === 0}
              className="inline-flex items-center gap-1.5 rounded-xs px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            >
              <CheckCheck aria-hidden="true" className="size-3.5" /> Mark all read
            </button>
          </header>
          {canOfferPush && (
            <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2 text-xs">
              <span className="text-muted-foreground">Get alerts on this device?</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={pushBusy}
                  onClick={async () => {
                    const key = pushKey.data?.publicKey;
                    if (!key) return;
                    setPushBusy(true);
                    try {
                      const existing = await currentSubscription();
                      if (existing && Notification.permission === 'granted') { setPushReady(true); return; }
                      const perm = await enablePush(key);
                      if (perm === 'granted') {
                        setPushReady(true);
                        toast('Device notifications enabled', 'success');
                      } else if (perm === 'denied') {
                        toast('Notifications blocked in browser settings', 'error');
                      }
                    } catch (e) {
                      toast(`Could not enable notifications: ${e instanceof Error ? e.message : String(e)}`, 'error');
                    } finally {
                      setPushBusy(false);
                    }
                  }}
                  className="rounded-xs bg-primary px-2 py-1 font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {pushBusy ? 'Turning on…' : 'Turn on'}
                </button>
                <button
                  type="button"
                  aria-label="Dismiss device notifications prompt"
                  onClick={() => {
                    setPushDismissed(true);
                    try { localStorage.setItem('careeragent_push_prompt_dismissed', '1'); } catch {}
                  }}
                  className="p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>
          )}
          <div className="max-h-[min(28rem,calc(100dvh-9rem))] overflow-y-auto overscroll-contain">
            {list.error ? (
              <p role="alert" className="px-4 py-8 text-center text-sm text-muted-foreground">Could not load notifications. <button type="button" className="underline underline-offset-4" onClick={() => void list.mutate()}>Try again</button></p>
            ) : !items ? (
              <p role="status" className="px-4 py-8 text-center text-sm text-muted-foreground">Loading…</p>
            ) : items.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-muted-foreground">Nothing new. Matches, tips and product news show up here.</p>
            ) : (
              <ul className="divide-y divide-border">
                {items.map((n) => (
                  <li key={n.id} className={cn('flex items-start gap-1 pr-2', !n.viewed_at && 'bg-muted/50')}>
                    <button type="button" onClick={() => openItem(n)} className="min-w-0 flex-1 px-4 py-3 text-left focus-visible:bg-muted focus-visible:outline-none hover:bg-muted">
                      <span className="flex items-center gap-2 text-xs text-muted-foreground">
                        {!n.viewed_at && <span aria-label="Unread" className="size-1.5 shrink-0 rounded-full bg-foreground" />}
                        <span>{KIND_LABEL[n.kind]}</span>
                        <span aria-hidden="true">·</span>
                        <time dateTime={n.created_at} title={new Date(n.created_at).toLocaleString()}>{timeAgo(n.created_at)}</time>
                      </span>
                      <span className={cn('mt-0.5 block text-sm text-foreground', !n.viewed_at && 'font-medium')}>{n.title}</span>
                      {n.body && <span className="mt-0.5 line-clamp-3 block whitespace-pre-line break-words text-sm text-muted-foreground">{n.body}</span>}
                    </button>
                    {!n.viewed_at && (
                      <IconButton label={`Mark "${n.title}" as read`} size="sm" className="mt-2 shrink-0" onClick={() => read(n, false)}>
                        <Check aria-hidden="true" />
                      </IconButton>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </Popover>
    </div>
  );
}
