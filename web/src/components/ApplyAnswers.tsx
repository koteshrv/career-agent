import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronDown, ClipboardList, Copy } from 'lucide-react';
import type { Job } from '../lib/api';
import type { CandidateProfile } from '../types/profile';
import { answersFor, type Answer } from '../lib/answers';
import { isPhoneWidth } from '../lib/applyFlow';
import { getStoredProfile, SYNC_EVENT } from '../lib/profileStorage';
import { draftKey, useDrafts } from '../lib/drafts';
import { useToast } from './ui/toast';
import { cn } from '../lib/utils';
import { AskAi } from './AskAi';

function useProfile(): CandidateProfile {
  const [profile, setProfile] = useState(getStoredProfile);
  useEffect(() => {
    const load = () => setProfile(getStoredProfile());
    window.addEventListener(SYNC_EVENT, load);
    window.addEventListener('storage', load);
    return () => {
      window.removeEventListener(SYNC_EVENT, load);
      window.removeEventListener('storage', load);
    };
  }, []);
  return profile;
}

/**
 * "Answers for this application": one tap copies each answer into the employer's form. Open on phones, where there is
 * no extension to fill the form; folded on desktop, where the extension does it. Read only from this browser's
 * profile, so a shared or public job link shows a visitor nothing but their own details (or a link to Profile).
 */
export function ApplyAnswers({ job, description }: { job: Job; description: string }) {
  const profile = useProfile();
  const drafts = useDrafts();
  const toast = useToast();
  const [open, setOpen] = useState(isPhoneWidth);
  const [copied, setCopied] = useState<string | null>(null);
  const letter = drafts[draftKey('cover_letter', job.id, job.company, job.title)]?.text;
  const { answers, missing } = answersFor(profile, letter);
  const empty = answers.length === 0;

  const copy = async (a: Answer) => {
    try {
      await navigator.clipboard.writeText(a.copy);
      setCopied(a.label);
      toast('Copied', 'success');
      setTimeout(() => setCopied((c) => (c === a.label ? null : c)), 1500);
    } catch {
      toast('Could not copy. Press and hold the text to copy it instead.', 'error');
    }
  };

  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="group mt-4 rounded-md border border-border bg-muted/50">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-3 [&::-webkit-details-marker]:hidden">
        <ClipboardList className="size-4 shrink-0 text-foreground" aria-hidden="true" />
        <span className="text-sm font-medium text-foreground">Answers for this application</span>
        <span className="hidden min-w-0 truncate text-xs text-muted-foreground lg:inline">The browser extension fills these in for you; copy them here if it can't</span>
        <ChevronDown className="ml-auto size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="px-3.5 pb-3.5">
        {empty ? (
          <p className="text-sm text-muted-foreground">
            Add your name, contact details, CTC and notice period on your <Link to="/profile" className="font-medium text-foreground underline underline-offset-4">Profile</Link> and they show here, one tap to copy into any application form.
          </p>
        ) : (
          <>
            <p className="mb-2 text-xs text-muted-foreground lg:hidden">Tap an answer to copy it, then paste it into {job.company}'s form.</p>
            <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {answers.map((a) => (
                <li key={a.label} className={cn(a.long && 'sm:col-span-2')}>
                  <button
                    type="button"
                    onClick={() => void copy(a)}
                    aria-label={`Copy ${a.label}`}
                    className="flex min-h-11 w-full items-center gap-3 rounded-xs border border-border bg-card px-3 py-2 text-left transition-colors hover:border-border-strong cursor-pointer"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs text-muted-foreground">{a.label}</span>
                      <span className={cn('block text-sm text-foreground', a.long ? 'line-clamp-2' : '[overflow-wrap:anywhere]')}>{a.shown}</span>
                    </span>
                    {copied === a.label ? <Check className="size-4 shrink-0 text-success" aria-hidden="true" /> : <Copy className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                  </button>
                </li>
              ))}
            </ul>
            {missing.length > 0 && (
              <p className="mt-2 text-xs text-muted-foreground">
                Not set: {missing.join(', ')}. <Link to="/profile" className="font-medium text-foreground underline underline-offset-4">Add on Profile</Link>
              </p>
            )}
          </>
        )}
        <AskAi job={job} description={description} />
      </div>
    </details>
  );
}
