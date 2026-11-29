import type { TailoredResume } from './tailoredResume';
import type { ChatMessage, ResumeChatResult, TailorWarning } from './saas/client';

/** A tailored draft as the chat sends and gets it: the JSON resume, or the user's own LaTeX. */
export type ChatDraft = { resume: TailoredResume } | { tex: string };

/** One line of the chat beside a tailored draft. An assistant turn keeps what it changed and the draft before it (Undo). */
export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  changes?: string[];
  rejected?: string[];
  warnings?: TailorWarning[];
  /** The draft as it was before this turn changed it; only on the last UNDO_KEEP changing turns. */
  before?: ChatDraft;
  undone?: boolean;
}

/** What a draft's chat keeps: the token tailoring issued, the job it is bound to (sent back exactly), the turns. */
export interface DraftChat {
  token: string;
  turnsLeft: number;
  job: { job_id?: string; job: { title: string; company: string; description: string } };
  turns: ChatTurn[];
  /** Why the token stopped working (403 draft_token_invalid or 429 chat_limit): the chat offers to tailor again. */
  ended?: string;
}

export const MAX_MESSAGES = 20;
export const MAX_CHARS = 2000;
// ponytail: undo snapshots are whole drafts; the last 10 changing turns keep one so 24 drafts stay within localStorage.
export const UNDO_KEEP = 10;

/** The last 20 turns as the API takes them, each at most 2000 chars; an undone change says so, so the model does not redo it. */
export const forApi = (turns: ChatTurn[]): ChatMessage[] =>
  turns.slice(-MAX_MESSAGES).map((t) => ({ role: t.role, content: (t.undone ? `${t.content}\n(The user undid this change.)` : t.content).slice(0, MAX_CHARS) }));

const same = (a: ChatDraft, b: ChatDraft) => JSON.stringify(a) === JSON.stringify(b);

/** The API's answer, appended as an assistant turn; `draft` is the new draft, or null when nothing changed. */
export function applyReply(chat: DraftChat, current: ChatDraft, res: ResumeChatResult): { chat: DraftChat; draft: ChatDraft | null } {
  const next: ChatDraft | null = res.resume ? { resume: res.resume } : typeof res.tex === 'string' ? { tex: res.tex } : null;
  const draft = next && !same(next, current) ? next : null;
  const turn: ChatTurn = {
    role: 'assistant', content: res.reply || (draft ? 'Done.' : 'Nothing needed changing.'),
    changes: res.changes ?? [], rejected: res.rejected ?? [], warnings: res.warnings ?? [], ...(draft ? { before: current } : {}),
  };
  let keep = UNDO_KEEP;
  const turns = [...chat.turns, turn].reverse().map((t) => (t.before && keep-- <= 0 ? { ...t, before: undefined } : t)).reverse();
  return { chat: { ...chat, turns, turnsLeft: typeof res.turns_left === 'number' ? res.turns_left : chat.turnsLeft - 1 }, draft };
}

/** Undo turn `i`: the draft as it was before it, with that turn and every later change marked undone. */
export function undoTurn(chat: DraftChat, i: number): { chat: DraftChat; draft: ChatDraft } | null {
  const before = chat.turns[i]?.before;
  if (!before || chat.turns[i].undone) return null;
  return { draft: before, chat: { ...chat, turns: chat.turns.map((t, j) => (j >= i && t.before ? { ...t, undone: true } : t)) } };
}

/** A stored chat, or null for anything else (an older draft has none). */
export function parseChat(v: unknown): DraftChat | null {
  const c = v as DraftChat | null;
  return c && typeof c === 'object' && typeof c.token === 'string' && c.token && Array.isArray(c.turns) && c.job?.job && typeof c.turnsLeft === 'number' ? c : null;
}

/** The chat a fresh tailor result opens, or null when the API is older and sent no token. */
export const newChat = (res: { draft_token?: string; chat_turns?: number }, job: DraftChat['job']): DraftChat | null =>
  res.draft_token ? { token: res.draft_token, turnsLeft: res.chat_turns ?? 50, job, turns: [] } : null;
