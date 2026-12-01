import { HOSTED_CONNECT_URL } from '../lib/backend';
import React from 'react';
import { RefreshCw, ExternalLink, Bookmark, Zap, Sparkles, Keyboard } from 'lucide-react';
import { JobDetails, TrackedApplication, ApplicationStatus, CompanySignal, FillReport } from '../types';
import { Mark } from './Logo';
import { CompanyLogo } from './CompanyLogo';
import { FitCard } from './FitCard';
import { ReferralCard } from './ReferralCard';
import { ResumePicker } from './ResumePicker';
import { Button, Chip, Empty, IconButton } from './ui';
import { STATUS_LABELS } from '../lib/status';
import type { ModeView } from '../lib/mode';

interface JobViewProps {
  job: JobDetails | null;
  loading: boolean;
  onRescan: () => void;
  onRemove: () => Promise<void> | void;
  tracked: TrackedApplication | null;
  onSave: () => Promise<void>;
  onStatusChange: (status: ApplicationStatus) => Promise<void>;
  onAutofill: () => Promise<void>;
  autofill: { busy: boolean; message: string | null; tone: 'success' | 'error' | 'idle'; report?: FillReport; aiRequests?: number };
  skills: { matched: string[]; missing: string[] } | null;
  signal: CompanySignal | null;
  /** What the active mode (CareerAgent account, own server, own AI key) shows and hides. */
  view: ModeView;
  onOpenSettings: () => void;
}

const STEPS = ['Reading the form', 'Filling your details', 'Attaching your resume', 'Reading each question', 'Drafting your answers', 'Picking the right options', 'Double-checking the fields'];
/** Which step the run is on; moves on every 2.2 s while busy. */
const useStep = (busy: boolean) => {
  const [i, setI] = React.useState(0);
  React.useEffect(() => {
    setI(0);
    if (!busy) return;
    const t = setInterval(() => setI((n) => Math.min(n + 1, STEPS.length - 1)), 2200);
    return () => clearInterval(t);
  }, [busy]);
  return i;
};

const hostOf = (u: string) => { try { return new URL(u).hostname; } catch { return ''; } };

export const JobView: React.FC<JobViewProps> = ({ job, loading, onRescan, onRemove, tracked, onSave, onStatusChange, onAutofill, autofill, skills, signal, view, onOpenSettings }) => {
  const [saving, setSaving] = React.useState(false);
  // The Naukri notice shows once the button is pressed, for that job only.
  const [naukriNoteFor, setNaukriNoteFor] = React.useState('');
  const hasKey = view.ai;
  const signedInAs = view.who;
  // Cloud autofill needs the account (its resume and answers come from there); your own server or key never does.
  const needsSignIn = view.autofillNeedsAccount && !view.configured;
  const step = useStep(autofill.busy);

  if (loading) {
    return (
      <div className="space-y-3 p-1" aria-busy="true" aria-label="Reading this page">
        <div className="h-4 w-1/3 animate-pulse rounded bg-muted" />
        <div className="h-5 w-4/5 animate-pulse rounded bg-muted" />
        <div className="h-4 w-1/2 animate-pulse rounded bg-muted" />
        <div className="mt-4 h-9 w-full animate-pulse rounded-sm bg-muted" />
      </div>
    );
  }

  if (!job) {
    return (
      <Empty
        icon={<Zap />}
        title="No job posting on this tab"
        body="Open a posting on Greenhouse, Lever, Ashby, Workday, LinkedIn or a company careers page."
        action={
          <Button size="sm" onClick={onRescan}>
            <RefreshCw />
            Scan again
          </Button>
        }
      />
    );
  }

  const naukri = /(^|\.)naukri\.com$/.test(hostOf(job.url));
  const total = skills ? skills.matched.length + skills.missing.length : 0;

  return (
    <div className="flex min-h-full flex-col gap-3">
      <section className="rounded-lg border border-border bg-card p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <CompanyLogo name={job.company} size={28} className="rounded-md border border-border" />
            <div className="min-w-0">
              <p className="truncate text-[13px] font-medium text-foreground">{job.company}</p>
              <p className="truncate text-[11px] text-muted-foreground">
                {job.location}
                {job.atsType !== 'generic' && <> · via {job.atsType}</>}
              </p>
            </div>
          </div>
          <IconButton label="Scan this page again" onClick={onRescan}>
            <RefreshCw />
          </IconButton>
        </div>
        {job.unrecognised && <p className="mt-2 rounded-md bg-muted px-2 py-1.5 text-[11px] text-muted-foreground">No job posting recognised here, so autofill will read whatever form is on this page.</p>}
        <h2 className="mt-2.5 text-[15px] font-medium leading-snug text-foreground line-clamp-2">{job.title}</h2>
        {job.url && (
          <a href={job.url} target="_blank" rel="noreferrer" className="mt-1 inline-flex max-w-full items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
            <ExternalLink className="size-3 shrink-0" />
            <span className="truncate">{job.url.replace(/^https?:\/\//, '')}</span>
          </a>
        )}

        {skills && total > 0 && (
          <div className="mt-3 border-t border-border pt-3">
            <p className="text-[11px] text-muted-foreground">
              <span className="font-medium text-foreground">
                {skills.matched.length} of {total}
              </span>{' '}
              of your skills appear on this page
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              {skills.matched.slice(0, 8).map((s) => (
                <Chip key={s} tone="good">
                  {s}
                </Chip>
              ))}
              {skills.missing.slice(0, 4).map((s) => (
                <Chip key={s}>{s}</Chip>
              ))}
            </div>
          </div>
        )}

        {signal && (
          <p className="mt-3 border-t border-border pt-3 text-[11px] text-muted-foreground">
            From {signal.total_applications} tracked applicants: {signal.median_response_days !== null ? `replies in about ${Math.round(signal.median_response_days)} days` : 'no reply times yet'}
            {signal.ghost_score >= 0.5 ? ', most never hear back' : signal.interview_rate >= 0.2 ? `, ${Math.round(signal.interview_rate * 100)}% get an interview` : ''}.
          </p>
        )}
      </section>

      {(view.mode === 'cloud' || view.score) && <FitCard job={job} credits={view.mode === 'cloud'} />}
      <ReferralCard job={job} ai={view.ai} />
      {view.mode === 'byok' && <p className="px-0.5 text-[11px] text-muted-foreground">Fit scores need the CareerAgent job index, so they are off with your own AI key.</p>}

      {autofill.busy && (
        <ol aria-label="Autofill progress" className="ca-steps space-y-2.5 rounded-lg border border-border bg-card p-3.5">
          {STEPS.map((label, n) => (
            <li key={label} className={`flex items-center gap-2.5 text-[12.5px] ${n < step ? 'text-muted-foreground' : n === step ? 'font-medium text-foreground' : 'text-muted-foreground/50'}`}>
              <span aria-hidden="true" className={`grid size-4 place-items-center rounded-full border text-[9px] ${n < step ? 'border-transparent bg-foreground text-background' : n === step ? 'ca-now border-foreground' : 'border-border'}`}>{n < step ? '✓' : ''}</span>
              {label}
            </li>
          ))}
        </ol>
      )}
      {autofill.message && (
        <div role="status" className={`ca-result rounded-lg border px-3 py-2.5 text-xs ${autofill.tone === 'success' ? 'border-transparent bg-[#dff5e8] text-foreground dark:bg-[#163526]' : 'border-destructive/30 bg-destructive/10 text-destructive'}`}>
          <p>{autofill.message}</p>
          {autofill.aiRequests !== undefined && (view.mode !== 'cloud' ? autofill.aiRequests > 0 : true) && (
            <p className="mt-1.5 flex justify-between border-t border-border/50 pt-1.5 text-[11px] text-muted-foreground">
              <span>AI used this run</span>
              <b className="font-medium text-foreground">{view.mode !== 'cloud' ? `${autofill.aiRequests} request${autofill.aiRequests > 1 ? 's' : ''} to ${view.mode === 'local' ? 'your server' : 'your provider'}` : autofill.aiRequests ? `${autofill.aiRequests} request${autofill.aiRequests > 1 ? 's' : ''} · ${autofill.aiRequests * 0.25} credits` : 'none · 0 credits'}</b>
            </p>
          )}
          <p className="mt-1.5 rounded-md bg-[#fff7e6] px-2 py-1.5 text-[11px] leading-snug text-[#92400e]">AI can make mistakes. Check every answer, including consent and declaration questions, before you submit.</p>
          {autofill.report && autofill.report.empty.length > 0 && (
            <ul className="mt-1.5 list-disc pl-4 text-[11px] text-amber-700 dark:text-amber-400">
              {autofill.report.empty.slice(0, 8).map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          {autofill.report && autofill.report.filled.length > 0 && (
            <details className="mt-1.5 text-[11px] text-muted-foreground">
              <summary className="cursor-pointer">What was filled</summary>
              <ul className="mt-1 list-disc pl-4">
                {autofill.report.filled.map((f, i) => (
                  <li key={i}>{f.label}: {f.value}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      <section className="sticky bottom-0 z-10 -mx-3.5 -mb-3.5 mt-auto space-y-2 border-t border-border bg-background px-3.5 pb-3.5 pt-3">
        {(view.configured || view.mode !== 'cloud') && !naukri && <ResumePicker />}
        <div className={`ca-dock ${autofill.busy ? 'ca-dock-busy' : ''}`}>
          <Button variant="primary" full onClick={naukri ? () => setNaukriNoteFor(job.url) : needsSignIn ? () => chrome.tabs.create({ url: HOSTED_CONNECT_URL }) : onAutofill} disabled={autofill.busy} className="ca-go h-11 text-[14px]">
            {autofill.busy ? <Mark size={22} busy /> : <Zap />}
            {autofill.busy ? <span key={step} className="ca-step">{STEPS[step]}<span className="ca-dots" /></span> : needsSignIn ? 'Sign in to autofill' : autofill.message ? 'Autofill again' : 'Autofill this application'}
          </Button>
          <div aria-hidden="true" className="ca-bar" />
        </div>
        {naukri && naukriNoteFor === job.url && <p role="status" className="px-0.5 text-[11px] text-muted-foreground">Autofill isn't available on Naukri: it asks its questions in its own chat, which we can't fill. Use Save to pipeline instead.</p>}
        {!(naukri && naukriNoteFor === job.url) && !autofill.busy && !autofill.message && <p className="px-0.5 text-[11px] text-muted-foreground">{view.mode === 'cloud' ? (signedInAs ? 'Uses up to 0.5 AI credits. Nothing is sent until you press Autofill.' : 'Autofill needs a free CareerAgent account: it fills your resume and answers from there.') : view.ai ? `Nothing is sent until you press Autofill. AI answers use ${view.mode === 'local' ? 'your server' : 'your own key'}.` : 'Autofill fills from your details in Settings. Add an AI key or server token there for answer drafts.'}</p>}
        {tracked ? (
          <label className="flex h-9 items-center justify-between rounded-lg border border-border bg-card px-3.5 text-[13px]">
            <span className="text-muted-foreground">In your pipeline</span>
            <button type="button" onClick={(e) => { e.preventDefault(); onRemove(); }} className="mr-auto ml-2 cursor-pointer text-[11px] text-muted-foreground underline hover:text-foreground">Remove</button>
            <select value={tracked.status} onChange={(e) => onStatusChange(e.target.value as ApplicationStatus)} aria-label="Stage" className="cursor-pointer bg-transparent font-medium text-foreground outline-none">
              {(Object.keys(STATUS_LABELS) as ApplicationStatus[]).map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <Button
            full
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSave();
              } finally {
                setSaving(false);
              }
            }}
          >
            <Bookmark />
            {saving ? 'Saving' : 'Save to pipeline'}
          </Button>
        )}

        <div className="flex items-start gap-2 px-0.5 pt-1 text-[11px] text-muted-foreground">
          <Keyboard className="mt-0.5 size-3.5 shrink-0" />
          <span>
            Alt+Shift+F autofills without opening this panel.{' '}
            {hasKey ? (
              <>
                <Sparkles className="inline size-3 align-[-2px]" /> {signedInAs ? `Signed in as ${signedInAs}. ` : ''}AI answers the questions your profile can't.
              </>
            ) : signedInAs ? (
              <>Signed in as {signedInAs}. CareerAgent AI is not available right now.</>
            ) : (
              <button type="button" onClick={onOpenSettings} className="font-medium text-primary hover:underline cursor-pointer">
                {view.mode === 'cloud' ? 'Sign in to CareerAgent to draft answers.' : view.mode === 'local' ? 'Add your server token to draft answers.' : 'Add your AI key to draft answers.'}
              </button>
            )}
          </span>
        </div>
      </section>
    </div>
  );
};
