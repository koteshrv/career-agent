import type { ApplicationStatus, ReplyEntry, ReplyType } from '../types/tracker.ts';
import { STATUS_ORDER } from '../types/tracker.ts';

export const REPLY_TYPES: Array<{ value: ReplyType; label: string }> = [
  { value: 'INTERVIEW', label: 'Interview invite' },
  { value: 'ASSESSMENT', label: 'Online assessment' },
  { value: 'REJECTION', label: 'Rejection' },
  { value: 'OFFER', label: 'Offer' },
  { value: 'OTHER', label: 'Other' },
];

export const replyLabel = (t: ReplyType) => REPLY_TYPES.find((r) => r.value === t)?.label ?? 'Other';

const TARGET: Record<ReplyType, ApplicationStatus | null> = {
  INTERVIEW: 'INTERVIEWING',
  ASSESSMENT: 'INTERVIEWING',
  OFFER: 'OFFER',
  REJECTION: 'ARCHIVED',
  OTHER: null,
};

/** Stage after a reply: moves forward only, never back from a later stage. */
export function statusAfterReply(current: ApplicationStatus, type: ReplyType): ApplicationStatus {
  const target = TARGET[type];
  return target && STATUS_ORDER.indexOf(target) > STATUS_ORDER.indexOf(current) ? target : current;
}

/** Newest reply by date (ties: the later-logged one). */
export function latestReply(replies?: ReplyEntry[]): ReplyEntry | undefined {
  return replies?.reduce<ReplyEntry | undefined>((best, r) => (!best || r.date >= best.date ? r : best), undefined);
}

/** Tolerant parse of stored/imported data: drops malformed entries. */
export function parseReplies(raw: unknown): ReplyEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.flatMap((r): ReplyEntry[] => {
    if (!r || typeof r !== 'object') return [];
    const { id, type, date, notes } = r as Record<string, unknown>;
    if (typeof id !== 'string' || typeof date !== 'string' || !REPLY_TYPES.some((t) => t.value === type)) return [];
    return [{ id, type: type as ReplyType, date, ...(typeof notes === 'string' && notes ? { notes } : {}) }];
  });
  return out.length ? out : undefined;
}
