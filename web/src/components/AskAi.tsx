import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Copy, Sparkles } from 'lucide-react';
import type { Job } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { ApiError, saas } from '../lib/saas/client';
import { aiFailureText } from '../lib/saas/limits';
import { Button } from './ui/button';
import { Textarea } from './ui/field';
import { useToast } from './ui/toast';

/**
 * "Ask AI" under the copy-ready answers: paste a question from the employer's form, get a short answer drafted from the
 * account's stored profile and resume (POST /v1/ai/draft-answer, the extension's path, no credits), edit it, copy it.
 */
export function AskAi({ job, description }: { job: Job; description: string }) {
  const { session, loading } = useAuth();
  const { pathname } = useLocation();
  const toast = useToast();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const ask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim()) return;
    setBusy(true);
    setNote('');
    try {
      const out = await saas().draftAnswer({ question: question.trim(), job: { title: job.title, company: job.company, excerpt: description.slice(0, 1500) } });
      setAnswer(out.answer);
      setNote(out.answer ? out.notes : out.notes || 'No answer came back. Try asking it another way.');
    } catch (err) {
      setNote(err instanceof ApiError ? aiFailureText(err.status, err.body, err.message) : 'Could not reach the AI. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(answer);
      toast('Copied', 'success');
    } catch {
      toast('Could not copy. Press and hold the text to copy it instead.', 'error');
    }
  };

  return (
    <div className="mt-3 border-t border-border pt-3">
      <h4 className="flex items-center gap-2 text-sm font-medium text-foreground">
        <Sparkles className="size-4" aria-hidden="true" />
        Ask AI
      </h4>
      {loading ? null : !session ? (
        <p className="mt-1.5 text-sm text-muted-foreground">
          <Link to={`/signin?next=${encodeURIComponent(pathname)}`} className="font-medium text-foreground underline underline-offset-4">Sign in to use AI</Link> for the questions a form asks in its own words, answered from your profile and resume.
        </p>
      ) : (
        <form onSubmit={ask} className="mt-2 space-y-2">
          <label className="sr-only" htmlFor={`ask-${job.id}`}>Paste a question from the application</label>
          <Textarea id={`ask-${job.id}`} value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={2000} rows={2} placeholder="Paste a question from the application, like “Why do you want to work here?”" />
          <Button type="submit" size="sm" variant="primary" disabled={busy || !question.trim()}>
            <Sparkles className={busy ? 'animate-pulse' : ''} />
            {busy ? 'Answering…' : 'Answer it'}
          </Button>
          {note && <p role="status" className="text-sm text-muted-foreground">{note}</p>}
          {answer && (
            <>
              <label className="sr-only" htmlFor={`answer-${job.id}`}>Answer, edit before you copy it</label>
              <Textarea id={`answer-${job.id}`} value={answer} onChange={(e) => setAnswer(e.target.value)} rows={5} />
              <Button type="button" size="sm" onClick={() => void copy()} disabled={!answer.trim()}>
                <Copy />
                Copy answer
              </Button>
            </>
          )}
        </form>
      )}
    </div>
  );
}
