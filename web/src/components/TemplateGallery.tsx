import { useRef, useState, type KeyboardEvent } from 'react';
import { Check } from 'lucide-react';
import { Dialog } from './ui/dialog';
import { Button } from './ui/button';
import { cn } from '../lib/utils';
import { TEMPLATES, templateInfo, type ResumeTemplate } from '../lib/tailoredResume';

/** Page 1 of the template on a sample resume, at A4 proportions (images are 604 px wide); a drawn page stands in until the image exists. */
function Thumb({ id, className }: { id: ResumeTemplate; className?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={cn('relative aspect-[210/297] overflow-hidden bg-white', className)}>
      {failed ? (
        <div aria-hidden="true" className="flex h-full flex-col gap-[6%] p-[12%]">
          <div className="mx-auto h-[4%] w-1/2 rounded-full bg-neutral-300" />
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-[5%]">
              <div className="h-[0.25rem] w-1/3 rounded-full bg-neutral-300" />
              <div className="h-[0.2rem] rounded-full bg-neutral-200" />
              <div className="h-[0.2rem] w-5/6 rounded-full bg-neutral-200" />
            </div>
          ))}
        </div>
      ) : (
        <img src={`/resume-templates/${id}.webp`} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} className="size-full object-cover object-top" />
      )}
    </div>
  );
}

const AtsNote = ({ ats }: { ats: boolean }) => (
  <span className={cn('text-xs', ats ? 'text-muted-foreground' : 'text-warning')}>{ats ? 'ATS-safe' : 'Less ATS-friendly'}</span>
);

/**
 * Every template, one radio group. Wide screens: a list beside a large page preview of the hovered or focused template.
 * Phones and tablets: a grid of cards. Arrow keys move focus (and the preview); click, Enter or Space picks.
 */
export function TemplateGallery({ value, onPick }: { value: ResumeTemplate; onPick: (t: ResumeTemplate) => void }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const [peek, setPeek] = useState<ResumeTemplate>(value);
  const shown = templateInfo(peek);
  const onKeyDown = (e: KeyboardEvent) => {
    const i = refs.current.findIndex((el) => el === document.activeElement);
    const n = TEMPLATES.length;
    const next = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: n - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    refs.current[(next + n) % n]?.focus();
  };
  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-6">
      <div role="radiogroup" aria-label="Resume template" onKeyDown={onKeyDown} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-1 lg:gap-1">
        {TEMPLATES.map((t, i) => {
          const selected = t.value === value;
          return (
            <button
              key={t.value}
              ref={(el) => { refs.current[i] = el; }}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={`${t.label}. ${t.hint} ${t.ats ? 'ATS-safe.' : 'Less ATS-friendly.'}`}
              tabIndex={selected ? 0 : -1}
              data-autofocus={selected || undefined}
              onMouseEnter={() => setPeek(t.value)}
              onFocus={() => setPeek(t.value)}
              onClick={() => onPick(t.value)}
              className={cn(
                'group flex cursor-pointer flex-col rounded-sm border p-1.5 text-left transition-colors lg:flex-row lg:items-center lg:gap-3 lg:p-2',
                selected ? 'border-foreground bg-muted' : 'border-border hover:border-border-strong hover:bg-muted/60 lg:border-transparent',
                peek === t.value && !selected && 'lg:border-border-strong lg:bg-muted/60'
              )}
            >
              <span className="relative block lg:w-11 lg:shrink-0">
                <Thumb id={t.value} className="rounded-xs border border-border" />
                {selected && (
                  <span className="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded-full bg-foreground text-background lg:-right-1.5 lg:-top-1.5 lg:size-4">
                    <Check className="size-3.5 lg:size-3" />
                  </span>
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="mt-2 flex items-baseline justify-between gap-2 px-1 lg:mt-0">
                  <span className="text-sm text-foreground">{t.label}</span>
                  <AtsNote ats={t.ats} />
                </span>
                <span className="mt-0.5 mb-1 block px-1 text-xs leading-snug text-muted-foreground lg:mb-0 lg:line-clamp-2">{t.hint}</span>
              </span>
            </button>
          );
        })}
      </div>
      <div className="hidden lg:block">
        <div className="sticky top-0 space-y-3">
          <Thumb key={shown.value} id={shown.value} className="rounded-sm border border-border shadow-sm" />
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 text-sm"><span className="text-foreground">{shown.label}</span> <span className="text-muted-foreground">· sample resume</span></p>
            <Button size="sm" variant={shown.value === value ? 'secondary' : 'primary'} disabled={shown.value === value} onClick={() => onPick(shown.value)}>
              {shown.value === value ? 'In use' : `Use ${shown.label}`}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The current template as a small page and its name; "Change" opens the gallery. A pick applies at once and closes it. */
export function TemplatePicker({ value, onChange }: { value: ResumeTemplate; onChange: (t: ResumeTemplate) => void }) {
  const [open, setOpen] = useState(false);
  const current = templateInfo(value);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={`Template: ${current.label}. Change template`}
        className="flex cursor-pointer items-center gap-2 rounded-xs border border-border py-1 pl-1 pr-2.5 text-sm transition-colors hover:border-border-strong hover:bg-muted"
      >
        <Thumb key={current.value} id={current.value} className="w-6 rounded-[3px] border border-border" />
        <span className="text-muted-foreground">Template</span>
        <span className="text-foreground">{current.label}</span>
        <span className="text-muted-foreground underline decoration-border-strong underline-offset-4">Change</span>
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} size="xl" title="Choose a template" description="Every template uses the same content; only the look changes. ATS-safe ones are single column with standard headings.">
        <TemplateGallery value={value} onPick={(t) => { onChange(t); setOpen(false); }} />
      </Dialog>
    </>
  );
}
