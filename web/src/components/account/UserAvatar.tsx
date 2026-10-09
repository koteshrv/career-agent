import type { User } from '../../lib/saas/types';
import { cn } from '../../lib/utils';

/** Profile photo, or initials on a neutral ground when there is none. Decorative: the name sits next to it. */
export function UserAvatar({ user, className }: { user: User; className?: string }) {
  const initials = (user.name || user.email).split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((s) => s[0]!.toUpperCase()).join('');
  return user.avatarUrl ? (
    <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" className={cn('size-8 shrink-0 rounded-full object-cover bg-muted', className)} />
  ) : (
    <span aria-hidden="true" className={cn('inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground', className)}>
      {initials}
    </span>
  );
}
