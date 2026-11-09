/** Follows and search alerts share one row shape for new-count and push state (openapi PushState + NewCount). */
export interface AlertState {
  push: boolean;
  push_enabled: boolean;
  push_reason: 'upgrade_required' | 'telegram_not_linked' | null;
  new_count: number;
  new_count_capped: boolean;
}

/** "5 new", "99+ new"; null when there is nothing new. */
export function newBadgeText(r: Pick<AlertState, 'new_count' | 'new_count_capped'>): string | null {
  if (r.new_count_capped) return '99+ new';
  return r.new_count > 0 ? `${Math.min(r.new_count, 99)} new` : null;
}

/** The line under a push switch when delivery will not happen, with where to fix it; null when it will. */
export function pushNotice(r: Pick<AlertState, 'push_enabled' | 'push_reason'>): { text: string; to: string } | null {
  if (r.push_enabled) return null;
  if (r.push_reason === 'upgrade_required') return { text: 'Instant alerts need CareerAgent Pro', to: '/pricing' };
  if (r.push_reason === 'telegram_not_linked') return { text: 'Link Telegram to get alerts', to: '/settings#notifications' };
  return null;
}

/** The switch cannot be turned on while the plan lacks the feature. */
export const pushLocked = (r: Pick<AlertState, 'push_reason'>) => r.push_reason === 'upgrade_required';

export const LIMIT_MESSAGES = {
  follow: 'You can follow up to 10 companies. Unfollow one first.',
  alert: 'You can have up to 5 search alerts. Delete one first.',
} as const;
