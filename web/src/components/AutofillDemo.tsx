import { useEffect, useState } from 'react';
import { Check, FileText } from 'lucide-react';
import { Mark } from './Logo';
import { cn } from '../lib/utils';

// A made-up profile: example.com, a 555-01xx number (reserved for fiction) and an -example LinkedIn handle, so no
// real person is implied. Labels are worded the way a form asks. The yes/no and the file render as their own controls.
const FIELDS = [
  ['Full name', 'Alex Rivera'],
  ['Email', 'alex@example.com'],
  ['Phone', '+1 555 010 0142'],
  ['LinkedIn', 'linkedin.com/in/alex-example'],
  ['Current salary (per year)', '$95,000'],
  ['Expected salary (per year)', '$110,000'],
  ['Notice period (days)', '30'],
  ['Authorized to work in this country?', 'Yes'],
  ['Why do you want to work at Example Labs?', 'I have spent five years building backend services like the ones your team ships, and I want to work on products at your scale.'],
  ['Resume', 'Alex_Rivera_Resume.pdf'],
] as const;

// One sequence: rest empty, cursor comes in, clicks Autofill, fields fill top to bottom, the report holds, rewind.
// Indexes into FIELDS: the four short ones sit two to a row; one is a yes/no, the last the attached file.
const HALF = new Set([4, 5, 6, 7]), YES_NO = 7, ANSWER = 8, FILE = FIELDS.length - 1;
const REST = 0, APPROACH = 1, CLICK = 2, FIRST = 3, REPORT = FIRST + FIELDS.length;
const delay = (step: number) =>
  step === REST ? 1400 : step === APPROACH ? 800 : step === CLICK ? 280 : step === REPORT ? 4200 : 420;

function useReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setReduced(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return reduced;
}

/** A looping, decorative replay of the extension filling an application form. The user, not the cursor, clicks Submit. */
export function AutofillDemo({ className }: { className?: string }) {
  const reduced = useReducedMotion();
  const [paused, setPaused] = useState(false);
  const [tick, setTick] = useState(REST);
  const step = reduced ? REPORT : tick;

  useEffect(() => {
    if (reduced || paused) return;
    const t = setTimeout(() => setTick((s) => (s === REPORT ? REST : s + 1)), delay(tick));
    return () => clearTimeout(t);
  }, [tick, paused, reduced]);

  const filled = Math.max(0, Math.min(FIELDS.length, step - CLICK));
  const done = step === REPORT;

  return (
    <div className={className} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <p className="sr-only">
        Animation: the CareerAgent extension fills a job application form with a sample profile, from name to resume, answers a custom question from the resume, then reports 10 of 10 fields filled and leaves Submit for you.
      </p>
      <div aria-hidden="true" className="select-none overflow-hidden rounded-md border border-border bg-card text-sm">
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <div className="truncate font-medium text-foreground">Backend Engineer</div>
            <div className="truncate text-xs text-muted-foreground">Example Labs, Remote</div>
          </div>
          <div className="relative shrink-0">
            <div
              className={cn(
                'flex h-8 items-center gap-1.5 rounded-xs border border-border-strong px-2.5 text-foreground transition-[transform,background-color] duration-150',
                step === CLICK && 'scale-95 bg-muted',
              )}
            >
              <Mark size={16} />
              Autofill
            </div>
            <Cursor
              className={cn(
                'absolute left-1/2 top-1/2 transition-[transform,opacity] duration-700 ease-out',
                step === APPROACH || step === CLICK || (step > CLICK && step < REPORT)
                  ? 'translate-x-0 translate-y-0 opacity-100'
                  : 'translate-x-8 translate-y-10 opacity-0',
              )}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-x-3 gap-y-2.5 px-4 py-3.5">
          {FIELDS.map(([label, value], i) => {
            const on = i < filled;
            const active = on && i === filled - 1 && !done;
            const ring = active ? 'border-success/50 bg-tint-green shadow-[0_0_0_3px_var(--tint-green)]' : on ? 'border-border-strong' : 'border-border bg-muted/50';
            return (
              <div key={label} className={cn('flex min-w-0 flex-col justify-end', !HALF.has(i) && 'col-span-2')}>
                <div className="mb-1 text-xs leading-snug text-muted-foreground">{label}</div>
                {i === YES_NO ? (
                  <div className="flex gap-1.5">
                    {['Yes', 'No'].map((v) => (
                      <span
                        key={v}
                        className={cn(
                          'flex h-7 flex-1 items-center justify-center rounded-xs border transition-[background-color,border-color,box-shadow,color] duration-500',
                          on && v === value ? cn(ring, 'text-foreground') : 'border-border text-muted-foreground',
                        )}
                      >
                        {v}
                      </span>
                    ))}
                  </div>
                ) : i === ANSWER ? (
                  // A custom question: the answer is drafted from the resume and the posting, and types in left to right.
                  <div className={cn('flex min-h-12 items-start rounded-xs border px-2 py-1.5 transition-[background-color,border-color,box-shadow] duration-500', ring)}>
                    <span
                      className={cn(
                        'min-w-0 text-xs leading-snug text-foreground transition-[clip-path] ease-out',
                        on ? 'duration-[900ms] [clip-path:inset(0_0_0_0)]' : 'duration-200 [clip-path:inset(0_100%_0_0)]',
                      )}
                    >
                      {value}
                    </span>
                  </div>
                ) : i === FILE ? (
                  // The attached file drops in as a chip, by opacity and transform alone.
                  <div className={cn('flex h-7 items-center rounded-xs border px-1 transition-[background-color,border-color,box-shadow] duration-500', ring)}>
                    <span
                      className={cn(
                        'flex h-5 min-w-0 items-center gap-1 rounded-xs bg-muted px-1.5 text-xs text-foreground transition-[opacity,transform] ease-out',
                        on ? 'translate-y-0 opacity-100 duration-300' : 'translate-y-1 opacity-0 duration-200',
                      )}
                    >
                      <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{value}</span>
                    </span>
                  </div>
                ) : (
                  <div className={cn('flex h-7 items-center rounded-xs border px-2 tabular-nums transition-[background-color,border-color,box-shadow] duration-500', ring)}>
                    <span
                      className={cn(
                        'min-w-0 truncate text-foreground transition-[clip-path] ease-out',
                        on ? 'duration-300 [clip-path:inset(0_0_0_0)]' : 'duration-200 [clip-path:inset(0_100%_0_0)]',
                      )}
                    >
                      {value}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border px-4 py-3">
          <span
            className={cn(
              'flex items-center gap-1.5 text-foreground transition-opacity duration-500',
              done ? 'opacity-100' : 'opacity-0',
            )}
          >
            <Check className="size-4 shrink-0 text-success" />
            Fill report: 10 of 10 filled, review and click Submit
          </span>
          <span
            className={cn(
              'ml-auto flex h-8 items-center rounded-xs bg-primary px-4 font-medium text-primary-foreground transition-shadow duration-700',
              done && 'shadow-[0_0_0_3px_var(--canvas),0_0_0_5px_var(--line-strong)]',
            )}
          >
            Submit
          </span>
        </div>
      </div>
    </div>
  );
}

function Cursor({ className }: { className?: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" className={cn('pointer-events-none drop-shadow-sm', className)}>
      <path d="M4 2.5v17l4.6-4.3 2.9 6.6 2.9-1.3-2.9-6.5H18L4 2.5Z" fill="var(--ink)" stroke="var(--canvas)" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}
