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
    const trimmedNotes = typeof notes === 'string' && notes.trim() ? notes.trim() : undefined;
    return [{ id, type: type as ReplyType, date, ...(trimmedNotes ? { notes: trimmedNotes } : {}) }];
  });
  return out.length ? out : undefined;
}

/**
 * Sorts replies newest first by date (YYYY-MM-DD).
 * When dates are equal, entries logged later (higher index in original array) appear first.
 */
export function sortRepliesNewestFirst(replies?: ReplyEntry[]): ReplyEntry[] {
  if (!replies || replies.length === 0) return [];
  return replies
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const cmp = b.entry.date.localeCompare(a.entry.date);
      if (cmp !== 0) return cmp;
      return b.index - a.index;
    })
    .map((item) => item.entry);
}

/** Deletes a single reply by ID. Returns undefined if no replies remain. */
export function deleteReplyEntry(replies: ReplyEntry[] | undefined, replyId: string): ReplyEntry[] | undefined {
  if (!replies || replies.length === 0) return undefined;
  const filtered = replies.filter((r) => r.id !== replyId);
  return filtered.length > 0 ? filtered : undefined;
}

/** Updates a single reply by ID. Preserves reply order and id. */
export function updateReplyEntry(
  replies: ReplyEntry[] | undefined,
  replyId: string,
  patch: Partial<Omit<ReplyEntry, 'id'>>
): ReplyEntry[] | undefined {
  if (!replies || replies.length === 0) return undefined;
  return replies.map((r) => {
    if (r.id !== replyId) return r;
    const nextType = patch.type ?? r.type;
    const nextDate = patch.date ?? r.date;
    const rawNotes = patch.notes !== undefined ? patch.notes : r.notes;
    const notes = typeof rawNotes === 'string' && rawNotes.trim() ? rawNotes.trim() : undefined;
    return {
      id: r.id,
      type: nextType,
      date: nextDate,
      ...(notes ? { notes } : {}),
    };
  });
}

export function replyChipTone(type: ReplyType): 'accent' | 'good' | 'neutral' | 'warn' {
  switch (type) {
    case 'INTERVIEW':
      return 'accent';
    case 'OFFER':
      return 'good';
    case 'ASSESSMENT':
      return 'warn';
    case 'REJECTION':
    case 'OTHER':
    default:
      return 'neutral';
  }
}

