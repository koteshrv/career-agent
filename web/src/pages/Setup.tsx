import { useCallback, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Check } from 'lucide-react';
import { Page, PageHeader } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { AiForm } from '../components/selfhost/AiForm';
import { BoardPicker } from '../components/selfhost/BoardPicker';
import { CrawlControl } from '../components/selfhost/Crawl';
import { useSelfhostStatus } from '../components/selfhost/useSelfhost';
import { useStoredProfile } from '../lib/profileStorage';
import { markSetupDone } from '../lib/setupFlag';
import { useNoIndex } from '../lib/docMeta';
import { cn } from '../lib/utils';

const STEPS = [
  { id: 1, label: 'AI provider' },
  { id: 2, label: 'Your resume' },
  { id: 3, label: 'Company boards' },
  { id: 4, label: 'First crawl' },
] as const;

function Skipping({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-xs bg-muted px-3.5 py-2.5 text-sm text-muted-foreground">
      <span className="font-medium text-foreground">If you skip this: </span>{children}
    </p>
  );
}

/** First-run wizard: AI provider, resume, boards, first crawl. Every step can be skipped, and says what stops working without it. */
export function Setup() {
  useNoIndex(true);
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const { data: status } = useSelfhostStatus();
  const profile = useStoredProfile();
  const step = Math.min(4, Math.max(1, Number(params.get('step')) || 1));
  const [picked, setPicked] = useState<number | null>(null);

  const aiDone = Boolean(status?.ai.configured);
  const resumeDone = Boolean(profile.firstName || profile.experiences.length);
  const boards = picked ?? status?.crawler.boards_selected ?? 0;
  const crawlDone = Boolean(status?.crawler.last_run_at) || (status?.crawler.jobs_active ?? 0) > 0;
  const done = [aiDone, resumeDone, boards > 0, crawlDone];

  const go = (n: number) => setParams({ step: String(n) }, { replace: true });
  const finish = () => { markSetupDone(); nav('/jobs', { replace: true }); };
  const onBoards = useCallback((n: number) => setPicked(n), []);

  return (
    <Page width="narrow">
      <PageHeader
        title="Set up CareerAgent"
        description="Four short steps. Each one can wait: skip what you are not ready for and come back from Settings."
        actions={<Button variant="ghost" onClick={finish}>Skip setup</Button>}
      />

      <nav aria-label="Setup steps" className="mb-8">
        <ol className="grid grid-cols-4 gap-2">
          {STEPS.map((s) => (
            <li key={s.id}>
              <button type="button" onClick={() => go(s.id)} aria-current={s.id === step ? 'step' : undefined} className={cn('flex w-full cursor-pointer flex-col items-start gap-1.5 border-t-2 pt-2 text-left transition-colors', s.id === step ? 'border-foreground' : done[s.id - 1] ? 'border-foreground/40' : 'border-border-strong hover:border-muted-foreground')}>
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  {done[s.id - 1] ? <Check className="size-3.5 text-foreground" aria-label="Done" /> : <span>{s.id}</span>}
                </span>
                <span className={cn('text-sm leading-tight', s.id === step ? 'font-medium text-foreground' : 'text-muted-foreground')}>{s.label}</span>
              </button>
            </li>
          ))}
        </ol>
      </nav>

      <section aria-labelledby="step-title" className="space-y-5">
        {step === 1 && (
          <>
            <div>
              <h2 id="step-title" className="text-lg font-semibold text-foreground">Choose an AI provider</h2>
              <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">CareerAgent uses AI to read your resume, score jobs against it, tailor resumes and write cover letters. Use a key you own, a model on your machine, or the CLI subscription you already pay for.</p>
            </div>
            <AiForm />
            <Skipping>tailoring, match scores, cover letters, resume import and chat stay off. Search, filters, companies, your pipeline and follow-ups keep working.</Skipping>
          </>
        )}

        {step === 2 && (
          <>
            <div>
              <h2 id="step-title" className="text-lg font-semibold text-foreground">Import your resume</h2>
              <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">Drop in a PDF or Word file and your profile and search defaults fill in. The file is read in this browser and stays on your machine.</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant={resumeDone ? 'secondary' : 'primary'} onClick={() => window.dispatchEvent(new Event('open_onboarding_modal'))}>{resumeDone ? 'Import a different resume' : 'Import a resume'}</Button>
              <Button variant="ghost" asChild><Link to="/profile">Fill in the profile by hand</Link></Button>
              {resumeDone && <span className="inline-flex items-center gap-1 text-sm text-foreground"><Check className="size-4" aria-hidden />Profile has {profile.firstName || 'your details'}.</span>}
            </div>
            {!aiDone && !resumeDone && <p className="text-sm text-muted-foreground">Reading a resume needs the AI provider from step 1. <button type="button" className="underline underline-offset-4 decoration-border-strong hover:decoration-foreground cursor-pointer" onClick={() => go(1)}>Set it up</button>, or fill the profile by hand.</p>}
            <Skipping>nothing is scored against you and the extension has no profile to autofill from. Add it any time from Profile.</Skipping>
          </>
        )}

        {step === 3 && (
          <>
            <div>
              <h2 id="step-title" className="text-lg font-semibold text-foreground">Pick company boards</h2>
              <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">The crawler reads the public career pages of the companies you choose. Start from a set, then add or remove single companies.</p>
            </div>
            <BoardPicker onChange={onBoards} />
            <Skipping>the crawler has nothing to read, so Jobs stays empty until you pick boards in Settings.</Skipping>
          </>
        )}

        {step === 4 && (
          <>
            <div>
              <h2 id="step-title" className="text-lg font-semibold text-foreground">Fetch your first jobs</h2>
              <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">The first run takes a few minutes, depending on how many boards you picked. You can open Jobs while it works; new postings appear as they land.</p>
            </div>
            <CrawlControl needBoards={boards === 0} label="Start the first crawl" />
            {boards === 0 && <p className="text-sm text-muted-foreground">No boards yet. <button type="button" className="underline underline-offset-4 decoration-border-strong hover:decoration-foreground cursor-pointer" onClick={() => go(3)}>Pick some</button>.</p>}
            <Skipping>nothing yet: the crawler also runs on its own schedule (every 12 hours unless you change it), and Settings has a Run now button.</Skipping>
          </>
        )}
      </section>

      <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <Button variant="ghost" onClick={() => go(step - 1)} disabled={step === 1}>Back</Button>
        <div className="flex items-center gap-2">
          {step < 4 ? (
            <>
              {!done[step - 1] && <Button variant="ghost" onClick={() => go(step + 1)}>Skip this step</Button>}
              <Button variant="primary" onClick={() => go(step + 1)}>Continue</Button>
            </>
          ) : (
            <Button variant="primary" onClick={finish}>Open Jobs</Button>
          )}
        </div>
      </div>
    </Page>
  );
}
