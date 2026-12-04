import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowUp, Check, RotateCcw, Sparkles, Undo2, X } from 'lucide-react';
import { Button } from './ui/button';
import { IconButton } from './ui/icon-button';
import { WorkingMark } from './AiWorking';
import { cn } from '../lib/utils';
import { aiError, resumeChat } from '../lib/saas/ai';
import { ApiError } from '../lib/saas/client';
import { groupWarnings } from '../lib/matchEvidence';
import { applyReply, forApi, MAX_CHARS, undoTurn, type ChatDraft, type DraftChat } from '../lib/resumeChat';
import { BETA_FREE } from '../lib/beta';
import { credits } from '../lib/saas/limits';
import type { CandidateProfile } from '../types/profile';

const SUGGESTIONS = ['Make the summary shorter', 'Emphasise leadership', 'Use more of the job’s keywords', 'Fit on one page'];

interface Props {
  open: boolean;
  onClose: () => void;
  chat: DraftChat;
  /** The draft as it now stands, the user's own edits included. */
  draft: ChatDraft;
  profile: CandidateProfile;
  /** A turn happened: keep the chat, and when `next` is given put that draft on screen. */
  onChange: (chat: DraftChat, next?: ChatDraft) => void;
  onRetailor: () => void;
  retailorCost: number;
  /** Optional queued message (e.g. "Fix with AI" from a LaTeX preview error); triggers once per unique id when open. */
  queuedMessage?: { id: number; text: string } | null;
}

/**
 * Chat beside a tailored draft (POST /v1/ai/resume-chat, free with the draft). A right-hand column from lg, a bottom
 * sheet below it. Each reply lists what changed and can be undone back to the draft before it.
 */
export function ResumeChat({ open, onClose, chat, draft, profile, onChange, onRetailor, retailorCost, queuedMessage }: Props) {
  const [text, setText] = useState('');
  const [working, setWorking] = useState(false);
  const [stage, setStage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Focus the box when the user opens the chat, not when it starts open with the page.
  const wasOpen = useRef(open);
  useEffect(() => { if (open && !wasOpen.current) input.current?.focus({ preventScroll: true }); wasOpen.current = open; }, [open]);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [chat.turns.length, working, error, stage]);

  // A last message from the user with no answer: the page was left mid-reply, or the call failed.
  const unanswered = !working && chat.turns.at(-1)?.role === 'user';
  const ended = chat.ended ?? (chat.turnsLeft <= 0 ? 'This draft has used its AI edits. Tailor again for a fresh draft.' : null);
  const ask = async (turns: DraftChat['turns']) => {
    const base = { ...chat, turns };
    onChange(base);
    setWorking(true);
    setStage('Reading your request and the draft');
    setError(null);
    try {
      const res = await resumeChat({ draft_token: chat.token, ...chat.job, ...draft, profile, messages: forApi(turns) }, setStage);
      const out = applyReply(base, draft, res);
      onChange(out.chat, out.draft ?? undefined);
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'draft_token_invalid' || e.code === 'chat_limit')) onChange({ ...base, ended: e.message });
      else setError(aiError(e).message);
    } finally {
      setWorking(false);
    }
  };
  const send = (content: string) => {
    const t = content.trim();
    if (!t || working || ended) return;
    setText('');
    void ask([...chat.turns, { role: 'user', content: t.slice(0, MAX_CHARS) }]);
  };
  const lastQueued = useRef<number | null>(null);
  useEffect(() => {
    if (!open || !queuedMessage || lastQueued.current === queuedMessage.id || working || ended) return;
    lastQueued.current = queuedMessage.id;
    send(queuedMessage.text);
  });
  const undo = (i: number) => {
    const u = undoTurn(chat, i);
    if (u) onChange(u.chat, u.draft);
  };

  if (!open) return null;
  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={onClose} aria-hidden="true" />
      <aside
        aria-label="Ask AI to edit this draft"
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
        className={cn(
          'fixed inset-x-0 bottom-0 z-50 flex h-[85dvh] min-w-0 flex-col rounded-t-md border border-border-strong bg-card shadow-md',
          'lg:static lg:inset-x-auto lg:bottom-auto lg:z-auto lg:h-full lg:min-h-0 lg:rounded-md lg:border-border lg:shadow-none'
        )}
      >
        <header className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-1.5 text-base font-medium text-foreground"><Sparkles className="size-4 text-muted-foreground" />Ask AI to edit</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {ended ? 'Chat ended for this draft' : `Free with this draft · ${chat.turnsLeft} edit${chat.turnsLeft === 1 ? '' : 's'} left`}
            </p>
          </div>
          <IconButton label="Close chat" size="sm" onClick={onClose} className="-mr-1.5"><X /></IconButton>
        </header>

        <div ref={list} className="flex-1 space-y-5 overflow-y-auto px-4 py-4" aria-live="polite">
          {chat.turns.length === 0 && !working && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">Ask for a change in plain words. The draft updates, and every edit is checked against your resume, like tailoring.</p>
              <div className="flex flex-wrap gap-2">
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" disabled={Boolean(ended)} onClick={() => send(s)} className="h-8 cursor-pointer rounded-full border border-border px-3 text-sm text-foreground transition-colors hover:bg-muted disabled:opacity-50">
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {chat.turns.map((t, i) => t.role === 'user' ? (
            <p key={i} className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-md bg-muted px-3 py-2 text-sm text-foreground">{t.content}</p>
          ) : (
            <div key={i} className="max-w-[95%] space-y-2 text-sm">
              <p className="whitespace-pre-wrap break-words text-foreground">{t.content}</p>
              {(t.changes?.length ?? 0) > 0 && (
                <ul className={cn('space-y-1 text-xs text-muted-foreground', t.undone && 'line-through')}>
                  {t.changes!.map((c, j) => <li key={j} className="flex gap-1.5"><Check className="mt-0.5 size-3 shrink-0" />{c}</li>)}
                </ul>
              )}
              {groupWarnings(t.warnings).length > 0 && !t.undone && (
                <div className="rounded-sm bg-tint-yellow px-2.5 py-2 text-xs text-foreground">
                  <p className="flex items-center gap-1.5"><AlertTriangle className="size-3.5" />Not in your resume, check before you send it</p>
                  <ul className="mt-1 space-y-0.5 pl-5">{groupWarnings(t.warnings).map((w) => <li key={w.where}>{w.where}: {w.claims.join(', ')}</li>)}</ul>
                </div>
              )}
              {(t.rejected?.length ?? 0) > 0 && (
                <div className="text-xs text-muted-foreground">
                  {/* The reply is the model's own words; what was refused is the check's, so it is said here whatever the reply says. */}
                  {!t.before && <p className="text-foreground">Nothing in the draft changed.</p>}
                  <p>Not applied: {t.rejected!.join(' ')}</p>
                </div>
              )}
              {t.before && (t.undone ? (
                <p className="text-xs text-muted-foreground">Undone</p>
              ) : (
                <Button size="sm" variant="ghost" className="-ml-2 h-7 px-2 text-xs" onClick={() => undo(i)} disabled={working}><Undo2 className="size-3.5" />Undo</Button>
              ))}
            </div>
          ))}
          {working && <Thinking stage={stage} />}
          {(error || unanswered) && !working && (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
              <span className="min-w-0 flex-1">{error ?? 'This message got no reply (the page was left or the AI timed out). Send it again?'}</span>
              <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => void ask(chat.turns)}><RotateCcw className="size-3.5" />Retry</Button>
            </div>
          )}
          {ended && (
            <div className="space-y-2 rounded-sm bg-muted p-3 text-sm">
              <p className="text-foreground">{ended}</p>
              <Button size="sm" onClick={onRetailor}><Sparkles />Tailor again{BETA_FREE ? '' : ` (${credits(retailorCost)} credit${retailorCost === 1 ? '' : 's'})`}</Button>
            </div>
          )}
        </div>

        <form
          className="border-t border-border p-3"
          onSubmit={(e) => { e.preventDefault(); send(text); }}
        >
          <div className="flex items-end gap-2 rounded-sm border border-border bg-background px-3 py-2 focus-within:border-border-strong">
            <textarea
              ref={input}
              aria-label="Ask for a change"
              rows={2}
              maxLength={MAX_CHARS}
              value={text}
              disabled={Boolean(ended)}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(text); } }}
              placeholder={ended ? 'Tailor again to keep editing' : 'Ask for a change, e.g. drop the bullet about…'}
              className="max-h-40 min-h-10 flex-1 resize-none bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [field-sizing:content] disabled:opacity-60"
            />
            <IconButton type="submit" label="Send" size="sm" disabled={!text.trim() || working || Boolean(ended)} className="bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground hover:brightness-95 disabled:opacity-30"><ArrowUp /></IconButton>
          </div>
          <p className="mt-1.5 px-1 text-[11px] text-muted-foreground">Enter to send, Shift+Enter for a new line</p>
        </form>
      </aside>
    </>
  );
}

/** The live step the API reports while it works (streamed), with the seconds so far, so a slow turn never looks stuck. */
function Thinking({ stage }: { stage: string }) {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const t0 = Date.now();
    const t = setInterval(() => setSecs(Math.round((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="flex items-start gap-2.5 text-sm" role="status">
      <WorkingMark className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p key={stage} className="text-foreground">{stage || 'Working on it'}</p>
        <p className="text-xs tabular-nums text-muted-foreground">{secs < 2 ? 'Just started' : `${secs} s`}</p>
      </div>
    </div>
  );
}
