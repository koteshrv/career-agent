import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FileText, Send, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDrafts } from '../lib/drafts';
import { useCreditWeights, useTelegramStatus } from '../lib/saas/hooks';
import { hasInstantAlerts } from '../lib/saas/plans';
import { credits } from '../lib/saas/limits';
import { BETA_FREE } from '../lib/beta';
import { readDismissed, visibleNextSteps, writeDismissed, type NextStep } from '../lib/nextSteps';
import { Button } from './ui/button';
import { IconButton } from './ui/icon-button';
import type { Job } from '../lib/api';

/**
 * Two dismissible prompts above the For you list: tailor the resume for the best match (the same context the reading
 * pane's "Tailored resume" action leaves for Drafts) and, on plans with instant alerts, link Telegram.
 * `job` is the top row of the Best match order, or undefined. Renders nothing until Telegram's status is known, so
 * the list does not move after it appears.
 */
export function NextSteps({ job, ready }: { job?: Job; ready: boolean }) {
  const { session } = useAuth();
  const navigate = useNavigate();
  const drafts = useDrafts();
  const weights = useCreditWeights();
  const tg = useTelegramStatus();
  const uid = session?.user.id ?? '';
  const [dismissed, setDismissed] = useState<NextStep[]>(() => readDismissed(uid));
  if (!uid || (!tg.data && !tg.error)) return null;
  const show = visibleNextSteps({
    ready,
    hasTailored: Object.values(drafts).some((d) => d.kind === 'resume'),
    canLinkTelegram: hasInstantAlerts(session) && Boolean(tg.data?.available) && !tg.data?.linked,
    dismissed,
  });
  const hide = (s: NextStep) => { const next = [...dismissed, s]; setDismissed(next); writeDismissed(uid, next); };
  const tailor = () => {
    if (!job) return;
    try {
      sessionStorage.setItem('careeragent_draft_context', JSON.stringify({ jobId: job.id, company: job.company, title: job.title, description: '' }));
    } catch {}
    hide('tailor');
    navigate(`/drafts?kind=resume&job=${encodeURIComponent(job.id)}`);
  };
  const cost = weights.tailor;
  const row = 'flex items-center gap-2 border-b border-border bg-muted/40 px-4 py-2.5 text-sm';
  return (
    <>
      {show.tailor && job && (
        <div role="note" className={row}>
          <FileText className="size-4 shrink-0 text-foreground" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-muted-foreground">
            Your best match: <span className="font-medium text-foreground">{job.title} at {job.company}</span>.
            {' '}Tailor your resume for it{!BETA_FREE && ` (${credits(cost)} AI credit${cost === 1 ? '' : 's'})`}.
          </p>
          <Button size="sm" variant="primary" onClick={tailor}>Tailor resume</Button>
          <IconButton size="sm" label="Dismiss" onClick={() => hide('tailor')}><X /></IconButton>
        </div>
      )}
      {show.telegram && (
        <div role="note" className={row}>
          <Send className="size-4 shrink-0 text-foreground" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-muted-foreground">
            Get new matches like these on Telegram. <Link to="/settings#notifications" className="font-medium text-foreground underline underline-offset-4">Set it up</Link>
          </p>
          <IconButton size="sm" label="Dismiss" onClick={() => hide('telegram')}><X /></IconButton>
        </div>
      )}
    </>
  );
}
