import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileText, Loader2, Lock, X } from 'lucide-react';
import { Button } from '../ui/button';
import { CompanyLogo } from '../CompanyLogo';
import { API_BASE_URL, indexFetch } from '../../lib/api';
import { readResumeText } from '../../lib/resumeText';
import { cn } from '../../lib/utils';

/** What POST /v1/match/preview returns for one job. */
export interface PreviewMatch {
  id: string; title: string; company: string; location: string | null;
  match: number; match_label: 'strong' | 'good' | 'fair' | 'low'; skills_have: string[];
}
export type PreviewState =
  | { kind: 'idle' }
  | { kind: 'working'; step: 'reading' | 'matching'; name: string }
  | { kind: 'done'; name: string; skills: string[]; matches: PreviewMatch[] }
  | { kind: 'error'; message: string };

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CHARS = 20_000; // the API's cap; the rest of a long CV adds nothing to a match
const TYPE = /\.(pdf|docx|txt)$/i;

/** The drop flow's state. The file is read in this browser; only its text (capped) goes to the API, which stores nothing. */
export function useResumePreview() {
  const [state, setState] = useState<PreviewState>({ kind: 'idle' });
  const run = useCallback(async (file: File) => {
    if (!TYPE.test(file.name)) return setState({ kind: 'error', message: 'Please choose a PDF, DOCX or TXT file.' });
    if (file.size > MAX_BYTES) return setState({ kind: 'error', message: 'That file is over 2 MB. Please choose a smaller one.' });
    try {
      setState({ kind: 'working', step: 'reading', name: file.name });
      const text = (await readResumeText(file)).slice(0, MAX_CHARS);
      if (text.replace(/\s/g, '').length < 40) return setState({ kind: 'error', message: 'We could not read any text in that file. Try a text-based PDF, a DOCX or a TXT file.' });
      setState({ kind: 'working', step: 'matching', name: file.name });
      const res = await indexFetch(`${API_BASE_URL}/v1/match/preview`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        return setState({ kind: 'error', message: res.status === 429 ? 'You have tried this a few times already. Sign in to keep going, or try again later.' : typeof body.error === 'string' ? body.error : 'Something went wrong. Please try again.' });
      }
      setState({ kind: 'done', name: file.name, skills: body.skills ?? [], matches: body.matches ?? [] });
    } catch (err) {
      // A bot check the visitor abandoned ends up here too; the message stays plain either way.
      setState({ kind: 'error', message: err instanceof Error && /verif/i.test(err.message) ? 'We could not verify your browser. Please reload and try again.' : 'We could not read that file. Please try another one, or try again.' });
    }
  }, []);
  return { state, run, clear: () => setState({ kind: 'idle' }) };
}

/** The hero's secondary control: a drop target that is also a real file button, keyboard and screen-reader friendly. */
export function ResumeDropZone({ preview }: { preview: ReturnType<typeof useResumePreview> }) {
  const [over, setOver] = useState(false);
  const busy = preview.state.kind === 'working';
  const err = preview.state.kind === 'error' ? preview.state.message : null;
  const pick = (f?: File | null) => { if (f) void preview.run(f); };
  return (
    <div className="mx-auto mt-3 max-w-[640px]">
      <label
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) pick(e.dataTransfer.files[0]); }}
        className={cn(
          'flex cursor-pointer flex-col items-center gap-0.5 rounded-lg border border-dashed border-border-strong px-4 py-3 text-center transition-colors hover:bg-muted/60 focus-within:ring-2 focus-within:ring-ring',
          over && 'border-foreground bg-muted', busy && 'pointer-events-none opacity-70',
        )}
      >
        <input
          type="file" accept=".pdf,.docx,.txt,application/pdf,text/plain" className="sr-only" disabled={busy}
          onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }}
        />
        <span className="inline-flex items-center gap-2 text-base font-medium text-foreground">
          {busy ? <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> : <FileText aria-hidden="true" className="size-4" />}
          {busy ? (preview.state.kind === 'working' && preview.state.step === 'reading' ? 'Reading your resume…' : 'Finding matches…') : 'Drop your resume to see matching jobs'}
        </span>
        <span className="text-sm text-muted-foreground">
          {busy ? 'This takes a couple of seconds.' : <>or <span className="underline underline-offset-4">choose a file</span> · PDF, DOCX or TXT, up to 2 MB · no sign-in</>}
        </span>
      </label>
      <p role="status" className={cn('mt-2 text-sm', err ? 'text-destructive' : 'sr-only')}>
        {err ?? (busy ? 'Working on your resume' : '')}
      </p>
    </div>
  );
}

const WORD = { strong: 'Strong', good: 'Good', fair: 'Fair', low: 'Possible' } as const;
const city = (loc: string | null) => {
  const first = loc?.split(';')[0].split(',')[0].trim() ?? '';
  return first && first.toLowerCase() !== 'unknown' ? (first === first.toUpperCase() ? first.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : first) : '';
};

/** The results: ten rows, the skills we found, what is and is not kept, and the way on to a saved account. */
export function MatchPanel({ state, onClear }: { state: Extract<PreviewState, { kind: 'done' }>; onClear: () => void }) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    head.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    head.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section aria-labelledby="matches" className="mx-auto mt-12 max-w-[820px] scroll-mt-20">
      <div className="mb-3 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id="matches" ref={head} tabIndex={-1} className="text-xl font-semibold tracking-tight text-foreground focus:outline-none">Top matches for your resume</h2>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
            <Lock aria-hidden="true" className="size-3.5 shrink-0" />
            <span>Your resume is read in your browser and is not saved.</span>
          </p>
        </div>
        <button type="button" onClick={onClear} className="inline-flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <X aria-hidden="true" className="size-3.5" />Clear
        </button>
      </div>

      {state.skills.length > 0 && (
        <div className="mb-4">
          <p className="mb-1.5 text-sm text-muted-foreground">Skills we found</p>
          <ul className="flex flex-wrap gap-1.5">
            {state.skills.map((s) => <li key={s} className="rounded-full border border-border bg-card px-2.5 py-0.5 text-sm text-foreground">{s}</li>)}
          </ul>
        </div>
      )}

      {state.matches.length === 0 ? (
        <p className="rounded-lg border border-border bg-card p-5 text-base text-muted-foreground">
          We found no close matches. Try a resume that lists your skills and roles, or <Link to="/jobs" className="text-foreground underline underline-offset-4">browse all jobs</Link>.
        </p>
      ) : (
        <ol className="grid grid-cols-[minmax(0,1fr)] gap-px overflow-hidden rounded-lg border border-border bg-border">
          {state.matches.map((m) => (
            <li key={m.id} className="relative flex items-center gap-3.5 bg-card px-4 py-3 hover:bg-muted/60 sm:px-5">
              <CompanyLogo name={m.company} size={36} className="shrink-0 rounded-xs" />
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-base font-medium text-foreground">
                  <Link to={`/jobs/${m.id}`} className="after:absolute after:inset-0">{m.title}</Link>
                </h3>
                <p className="truncate text-sm text-muted-foreground">{[m.company, city(m.location)].filter(Boolean).join(' · ')}</p>
                {m.skills_have.length > 0 && <p className="hidden truncate text-sm text-muted-foreground sm:block">You have: {m.skills_have.slice(0, 4).join(', ')}</p>}
              </div>
              <span className={cn('shrink-0 rounded-full border px-2.5 py-0.5 text-sm', m.match_label === 'strong' ? 'border-foreground text-foreground' : 'border-border text-muted-foreground')}>
                {WORD[m.match_label]}<span className="hidden sm:inline"> match</span>
              </span>
            </li>
          ))}
        </ol>
      )}

      <div className="mt-5 flex flex-col items-center gap-3 rounded-lg border border-border-strong bg-card p-5 text-center sm:flex-row sm:justify-between sm:text-left">
        <p className="text-base text-foreground">Sign in to save these matches, tailor your resume and track applications.</p>
        <Button asChild variant="primary" size="lg" className="shrink-0"><Link to="/signin">Sign in</Link></Button>
      </div>
    </section>
  );
}
