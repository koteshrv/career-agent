import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { Page, PageHeader } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { Field, Input, Select, Textarea } from '../components/ui/field';
import { useAuth } from '../context/AuthContext';
import { ApiError, sendFeedback, type FeedbackKind } from '../lib/saas/client';

const KINDS: { value: FeedbackKind; label: string }[] = [
  { value: 'bug', label: 'Something is broken' },
  { value: 'job', label: 'A problem with a job' },
  { value: 'idea', label: 'An idea' },
  { value: 'other', label: 'Something else' },
];

/** Feedback form. Works signed out. POST /v1/feedback. */
export function Report() {
  const [params] = useSearchParams();
  const { session } = useAuth();
  const q = params.get('kind');
  const [kind, setKind] = useState<FeedbackKind>(KINDS.some((k) => k.value === q) ? (q as FeedbackKind) : 'bug');
  const [message, setMessage] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const jobId = params.get('job') || undefined;
  const pageUrl = (params.get('from') || document.referrer || '').slice(0, 2000) || undefined;
  const contact = email || session?.user.email || '';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await sendFeedback({ kind, message: message.trim(), page_url: pageUrl, job_id: jobId, contact_email: contact || undefined });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 429 ? 'Too many reports. Try again later.' : err instanceof Error ? err.message : 'Could not send. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Page>
        <div role="status" className="flex flex-col items-center py-12 text-center">
          <CheckCircle2 className="size-8 text-success" aria-hidden="true" />
          <p className="mt-2 text-base font-medium text-foreground">Thank you, we got it.</p>
          <Link to="/jobs" className="mt-3 text-sm underline underline-offset-4">Back to jobs</Link>
        </div>
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader title="Report a problem" description="CareerAgent is in free beta. Tell us what went wrong or what you would change." />
      <form onSubmit={submit} className="mt-6 space-y-4">
        {error && <p role="alert" className="rounded-sm border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
        <Field label="What is this about?">
          <Select value={kind} onChange={(e) => setKind(e.target.value as FeedbackKind)}>
            {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </Select>
        </Field>
        <Field label="Details" hint={`${message.length}/4000`}>
          <Textarea rows={6} required minLength={1} maxLength={4000} value={message} onChange={(e) => setMessage(e.target.value)} />
        </Field>
        <Field label="Email (optional)" hint="Only if you want a reply.">
          <Input type="email" autoComplete="email" value={contact} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        {(jobId || pageUrl) && <p className="break-all text-xs text-muted-foreground">Sent with: {jobId && `job ${jobId}`}{jobId && pageUrl && ', '}{pageUrl}</p>}
        <Button variant="primary" type="submit" disabled={busy || !message.trim()}>{busy ? 'Sending' : 'Send'}</Button>
      </form>
    </Page>
  );
}
