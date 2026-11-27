import { useState, useRef, useEffect, useId } from 'react';
import { createPortal } from 'react-dom';
import { ShieldCheck, AlertCircle, AlertTriangle, Check, X } from 'lucide-react';
import { Field, Textarea } from './ui/field';
import { IconButton } from './ui/icon-button';
import { cn } from '../lib/utils';
import type { ResumeEntry, TailoredResume, TailorEdit } from '../lib/tailoredResume';
import type { TailorWarning } from '../lib/saas/client';
import { groupWarnings } from '../lib/matchEvidence';
import { computeAtsScore } from '../lib/atsScore.ts';

const dates = (e: ResumeEntry) => [e.start, e.end].filter(Boolean).join(' – ');
const heading = (e: ResumeEntry) => [e.title, e.company].filter(Boolean).join(', ');
const clean = (l: string[]) => l.map((s) => s.trim()).filter(Boolean);

export interface AtsCheckPanelProps {
  resume: TailoredResume;
  jobDescription?: string;
  company?: string;
  jobTitle?: string;
}

/**
 * Compact ATS score chip and accessible detail sheet.
 * Renders a color-coded chip ("ATS 83") in the toolbar that opens a side sheet
 * with all checks, honest heuristic explanations, and actionable fixes.
 */
export function AtsCheckPanel({ resume, jobDescription, company, jobTitle }: AtsCheckPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [showPassing, setShowPassing] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  const { score, checks } = computeAtsScore(resume, jobDescription, { company, jobTitle });

  const issues = checks.filter((c) => c.status !== 'pass');
  const passing = checks.filter((c) => c.status === 'pass');
  const fixCount = issues.length;

  const chipColorClass =
    score >= 80
      ? 'bg-tint-green text-foreground border border-success/30 hover:bg-tint-green/80'
      : score >= 60
        ? 'bg-tint-yellow text-foreground border border-warning/30 hover:bg-tint-yellow/80'
        : 'bg-tint-pink text-foreground border border-destructive/30 hover:bg-tint-pink/80';

  const scorePillClass =
    score >= 80
      ? 'bg-tint-green text-foreground'
      : score >= 60
        ? 'bg-tint-yellow text-foreground'
        : 'bg-tint-pink text-foreground';

  useEffect(() => {
    if (!isOpen) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setIsOpen(false);
        triggerRef.current?.focus();
      }
      if (e.key === 'Tab' && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previouslyFocused?.focus?.();
    };
  }, [isOpen]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-label={`ATS check score ${score} out of 100. ${fixCount === 0 ? 'All checks pass' : `${fixCount} ${fixCount === 1 ? 'fix' : 'fixes'} suggested`}. Click to view details.`}
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-sm font-medium cursor-pointer transition-colors',
          'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
          chipColorClass
        )}
      >
        <ShieldCheck className="size-3.5 text-foreground" aria-hidden="true" />
        <span className="tabular-nums">ATS {score}</span>
      </button>

      {isOpen &&
        createPortal(
          <div className="fixed inset-0 z-50 flex justify-end">
            <div
              className="fixed inset-0 bg-black/40 backdrop-blur-[1px] transition-opacity"
              onClick={() => setIsOpen(false)}
              aria-hidden="true"
            />
            <div
              ref={panelRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              tabIndex={-1}
              className="relative z-10 flex h-full w-full flex-col bg-card border-l border-border shadow-2xl sm:max-w-md focus:outline-none"
            >
              <div className="flex items-center justify-between border-b border-border px-5 py-4">
                <div className="flex items-center gap-2.5">
                  <ShieldCheck className="size-4 text-foreground" aria-hidden="true" />
                  <h2 id={titleId} className="text-base font-semibold text-foreground">
                    ATS check
                  </h2>
                  <span className={cn('rounded-full px-2 py-0.5 text-sm font-medium tabular-nums', scorePillClass)}>
                    {score}/100
                  </span>
                </div>
                <IconButton label="Close" size="sm" onClick={() => setIsOpen(false)} className="-mr-1 shrink-0">
                  <X className="size-4" />
                </IconButton>
              </div>

              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-sm">
                <div className="rounded-xs border border-border/70 bg-muted/30 p-3 leading-relaxed">
                  <p className="font-medium text-foreground">
                    Checks formatting and keywords an applicant tracking system reads. Nothing is sent to AI.
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    A heuristic check based on standard ATS screening conventions.
                  </p>
                </div>

                {fixCount === 0 ? (
                  <div className="flex items-start gap-2 rounded-xs bg-tint-green/40 p-3 text-foreground">
                    <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-foreground" />
                    <div>
                      <p className="font-medium text-sm">All 8 ATS checks are passing.</p>
                      <p className="mt-0.5 text-sm text-muted-foreground leading-relaxed">
                        Your resume structure, headings, dates, and bullets meet standard parseability criteria.
                      </p>
                    </div>
                  </div>
                ) : (
                  <p className="text-muted-foreground font-normal">
                    {fixCount} {fixCount === 1 ? 'fix' : 'fixes'} suggested to improve automated screening.
                  </p>
                )}

                {issues.length > 0 && (
                  <div className="space-y-3">
                    {issues.map((check) => {
                      const isFail = check.status === 'fail';
                      return (
                        <div
                          key={check.id}
                          className="space-y-2 rounded-xs border border-border/80 bg-muted/20 p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              {isFail ? (
                                <AlertCircle aria-hidden="true" className="size-3.5 shrink-0 text-destructive" />
                              ) : (
                                <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0 text-foreground" />
                              )}
                              <span className="font-medium text-foreground">{check.label}</span>
                            </div>
                            <span
                              className={cn(
                                'rounded-full px-2 py-0.5 text-sm font-normal',
                                isFail ? 'bg-tint-pink text-foreground' : 'bg-tint-yellow text-foreground'
                              )}
                            >
                              {isFail ? 'Fix needed' : 'Suggested'}
                            </span>
                          </div>

                          <p className="text-muted-foreground leading-relaxed">{check.explanation}</p>
                          <p className="text-foreground leading-relaxed">{check.detail}</p>

                          {check.fix && (
                            <div className="rounded-xs border border-border/40 bg-card px-2.5 py-1.5 text-foreground">
                              <span className="text-muted-foreground">Fix: </span>
                              <span>{check.fix}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {passing.length > 0 && (
                  <div className="pt-2 border-t border-border">
                    <button
                      type="button"
                      onClick={() => setShowPassing((prev) => !prev)}
                      className="cursor-pointer text-sm font-normal text-muted-foreground underline-offset-2 hover:underline"
                    >
                      {showPassing ? 'Hide passed checks' : `Show ${passing.length} passed checks`}
                    </button>
                    {showPassing && (
                      <ul className="mt-2.5 space-y-2">
                        {passing.map((check) => (
                          <li
                            key={check.id}
                            className="space-y-1 rounded-xs border border-border/40 bg-card p-2.5"
                          >
                            <div className="flex items-center gap-1.5 font-medium text-foreground">
                              <Check aria-hidden="true" className="size-3.5 shrink-0 text-success" />
                              <span>{check.label}</span>
                            </div>
                            <p className="text-muted-foreground text-sm leading-relaxed pl-5">
                              {check.explanation}
                            </p>
                            <p className="text-muted-foreground text-sm leading-relaxed pl-5">
                              {check.detail}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

/**
 * The tailored resume's wording, editable: summary, skills (comma-separated) and each role's bullets (one per line).
 * Employers, titles and dates stay as tailoring left them, so they keep matching the profile. Bullets split losslessly
 * and the skills text is kept as typed, so nothing is trimmed under the cursor; the server trims before rendering.
 * Give it a new `key` when a different resume is loaded.
 */
export function ResumeEditor({
  resume,
  onChange,
}: {
  resume: TailoredResume;
  onChange: (r: TailoredResume) => void;
  jobDescription?: string;
}) {
  const [skills, setSkills] = useState(() => resume.skills.join(', '));
  const setEntry = (i: number, bullets: string[]) =>
    onChange({ ...resume, experience: resume.experience.map((e, j) => (j === i ? { ...e, bullets } : e)) });
  const setSection = (i: number, items: string[]) =>
    onChange({ ...resume, sections: (resume.sections ?? []).map((x, j) => (j === i ? { ...x, items } : x)) });
  return (
    <div className="space-y-4 p-4">
      <Field label="Summary">
        <Textarea rows={4} value={resume.summary} onChange={(e) => onChange({ ...resume, summary: e.target.value })} />
      </Field>
      <Field label="Skills" hint="Comma-separated, most relevant first.">
        <Textarea rows={3} value={skills} onChange={(e) => { setSkills(e.target.value); onChange({ ...resume, skills: clean(e.target.value.split(',')) }); }} />
      </Field>
      {resume.experience.map((e, i) => (
        <Field key={i} label={<>{heading(e)}{dates(e) && <span className="font-normal text-muted-foreground"> · {dates(e)}</span>}</>} hint={i === 0 ? 'One bullet per line.' : undefined}>
          <Textarea rows={Math.min(8, Math.max(3, e.bullets.length + 1))} value={e.bullets.join('\n')} onChange={(ev) => setEntry(i, ev.target.value.split('\n'))} />
        </Field>
      ))}
      {(resume.sections ?? []).map((x, i) => (
        <Field key={`s${i}`} label={x.title}>
          <Textarea rows={Math.min(8, Math.max(2, x.items.length + 1))} value={x.items.join('\n')} onChange={(ev) => setSection(i, ev.target.value.split('\n'))} />
        </Field>
      ))}
    </div>
  );
}

/** Roughly what the PDF shows: one column, standard headings, real text. */
export function ResumePreview({ resume, edits }: { resume: TailoredResume; edits?: TailorEdit[] }) {
  // Changed lines get a green wash (reworded and added bullets, the summary, the skills line).
  const changed = new Set((edits ?? []).filter((e) => e.kind === 'rewrite' || e.kind === 'add').map((e) => e.after.trim()));
  const hi = (changedLine: boolean) => (changedLine ? 'rounded-xs bg-tint-green px-1 -mx-1' : undefined);
  const hasEdit = (k: TailorEdit['kind']) => !!edits?.some((e) => e.kind === k);
  const skills = clean(resume.skills);
  const h = 'mt-5 mb-1.5 text-xs font-semibold tracking-wider text-foreground uppercase';
  return (
    <article className="break-words p-5 font-serif text-sm leading-relaxed text-foreground sm:p-7">
      {resume.name && <h3 className="text-center text-xl font-semibold">{resume.name}</h3>}
      {resume.headline && <p className="text-center">{resume.headline}</p>}
      {resume.contact.length > 0 && <p className="text-center text-muted-foreground">{resume.contact.join('  |  ')}</p>}
      {resume.summary.trim() && (<><h4 className={h}>Summary</h4><p className={hi(hasEdit('summary'))}>{resume.summary}</p></>)}
      {skills.length > 0 && (<><h4 className={h}>Skills</h4><p className={hi(hasEdit('skills'))}>{skills.join(', ')}</p></>)}
      {resume.experience.length > 0 && <h4 className={h}>Experience</h4>}
      {resume.experience.map((e, i) => (
        <section key={i} className="mb-3">
          <p className="flex flex-wrap justify-between gap-x-3">
            <span className="font-semibold">{heading(e)}</span>
            <span className="text-muted-foreground">{dates(e)}</span>
          </p>
          {e.location && <p className="italic">{e.location}</p>}
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {clean(e.bullets).map((b, j) => <li key={j} className={hi(changed.has(b))}>{b}</li>)}
          </ul>
        </section>
      ))}
      {resume.education.length > 0 && <h4 className={h}>Education</h4>}
      {resume.education.map((e, i) => (
        <section key={i} className="mb-2">
          <p className="flex flex-wrap justify-between gap-x-3">
            <span className="font-semibold">{e.institution}</span>
            <span className="text-muted-foreground">{e.year}</span>
          </p>
          {(e.degree || e.field) && <p>{[e.degree, e.field].filter(Boolean).join(', ')}</p>}
        </section>
      ))}
      {(resume.sections ?? []).map((x, i) => (
        <section key={`s${i}`}>
          <h4 className={h}>{x.title}</h4>
          <ul className="list-disc space-y-0.5 pl-5">{clean(x.items).map((b, j) => <li key={j} className={hi(changed.has(b))}>{b}</li>)}</ul>
        </section>
      ))}
      {(resume.details?.length ?? 0) > 0 && (<><h4 className={h}>Personal details</h4><ul className="list-disc space-y-0.5 pl-5">{resume.details!.map((d, j) => <li key={j}>{d}</li>)}</ul></>)}
    </article>
  );
}

const KIND_TITLE: Record<TailorEdit['kind'], string> = { summary: 'Summary rewritten', skills: 'Skills reordered', order: 'Bullets reordered', rewrite: 'Bullet reworded', add: 'Bullet added from what you wrote', remove: 'Bullet removed' };

/**
 * What tailoring changed, edit by edit, with the before and after; and what the check refused (the original was kept).
 * `changes` is the one-line list an older API (or a reopened draft) has instead of `edits`.
 */
export function TailorChanges({ edits, changes, rejected, notes, warnings = [], resume }: { resume?: TailoredResume; edits: TailorEdit[]; changes: string[]; rejected: string[]; notes: string[]; warnings?: TailorWarning[] }) {
  const empty = !edits.length && !changes.length;
  const flagged = groupWarnings(warnings);
  return (
    <div className="space-y-4 p-4 text-sm">
      {flagged.length > 0 && (
        <div role="alert" className="rounded-sm border border-border bg-tint-yellow p-3 text-foreground">
          <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="size-4" />Check these before you send it</p>
          <p className="mt-1 text-xs">These numbers or names are in the tailored text but not in your resume. Remove them unless they are true.</p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5">{flagged.map((f) => <li key={f.where}>{f.where}: {f.claims.join(', ')}</li>)}</ul>
        </div>
      )}
      {empty ? (
        <p className="text-muted-foreground">Nothing needed changing: your resume already leads with what this posting asks for. Every section is as you wrote it.</p>
      ) : (
        <p className="text-muted-foreground">Only these parts changed. Every other section, role and bullet is exactly as in your resume.</p>
      )}
      {resume && edits.some((e) => e.kind !== 'order' && e.kind !== 'remove') && (
        <div>
          <p className="mb-1 text-xs text-muted-foreground"><span className="rounded-xs bg-tint-green px-1 text-foreground">Highlighted</span> lines are the ones tailoring changed or added.</p>
          <div className="rounded-sm border border-border"><ResumePreview resume={resume} edits={edits} /></div>
        </div>
      )}
      {edits.length > 0 ? (
        <ol className="space-y-3">
          {edits.map((e, i) => (
            <li key={i} className="rounded-sm border border-border p-3">
              <p className="text-xs font-medium text-muted-foreground">{KIND_TITLE[e.kind]}{e.where && e.kind !== 'summary' && e.kind !== 'skills' ? ` · ${e.where}` : ''}</p>
              {e.kind === 'order' ? (
                <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 text-foreground">{e.after.split('\n').map((b, j) => <li key={j}>{b}</li>)}</ol>
              ) : (
                <div className="mt-1.5 space-y-1">
                  {e.before && <p className={cn('rounded-xs bg-tint-pink px-2 py-1 text-muted-foreground line-through decoration-destructive/60')}><span className="sr-only">Before: </span>{e.before}</p>}
                  {e.kind !== 'remove' && <p className="rounded-xs bg-tint-green px-2 py-1 text-foreground"><span className="sr-only">After: </span>{e.after}</p>}
                </div>
              )}
            </li>
          ))}
        </ol>
      ) : changes.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-foreground">{changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
      )}
      {notes.length > 0 && (
        <div>
          <p className="text-xs text-muted-foreground">The AI's notes</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
        </div>
      )}
      {rejected.length === 0 && edits.length > 0 && <p className="text-xs text-muted-foreground">Nothing was refused: every suggestion was supported by your resume or what you wrote.</p>}
      {rejected.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">Suggestions refused because your resume does not support them ({rejected.length})</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 break-words text-muted-foreground">{rejected.map((r, i) => <li key={i}>{r}</li>)}</ul>
        </details>
      )}
    </div>
  );
}
