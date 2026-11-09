import { useState } from 'react';
import { ChevronDown, ShieldCheck, AlertCircle, AlertTriangle, Check } from 'lucide-react';
import { Field, Textarea } from './ui/field';
import { cn } from '../lib/utils';
import type { ResumeEntry, TailoredResume, TailorEdit } from '../lib/tailoredResume';
import { computeAtsScore } from '../lib/atsScore.ts';

const dates = (e: ResumeEntry) => [e.start, e.end].filter(Boolean).join(' – ');
const heading = (e: ResumeEntry) => [e.title, e.company].filter(Boolean).join(', ');
const clean = (l: string[]) => l.map((s) => s.trim()).filter(Boolean);

/**
 * Compact, collapsible ATS parseability check panel.
 * Default collapsed: displays overall score (0-100) and count of fixes.
 * Expanded: lists all failing/warning checks with actionable fix recommendations.
 */
function AtsCheckPanel({ resume, jobDescription }: { resume: TailoredResume; jobDescription?: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const [showPassing, setShowPassing] = useState(false);
  const { score, checks } = computeAtsScore(resume, jobDescription);

  const issues = checks.filter((c) => c.status !== 'pass');
  const passing = checks.filter((c) => c.status === 'pass');
  const fixCount = issues.length;

  const scorePillClass =
    score >= 80 ? 'bg-tint-green text-foreground' : score >= 60 ? 'bg-tint-yellow text-foreground' : 'bg-tint-pink text-foreground';

  return (
    <div className="rounded-xs border border-border bg-card transition-colors">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="flex w-full cursor-pointer items-center justify-between gap-3 p-3 text-left transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        aria-expanded={isOpen}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
            <ShieldCheck aria-hidden="true" className="size-3.5 text-foreground" />
            <span>ATS check</span>
          </div>
          <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium tabular-nums', scorePillClass)}>
            {score}/100
          </span>
          <span className="text-xs font-normal text-muted-foreground">
            {fixCount === 0 ? 'All checks pass' : `${fixCount} ${fixCount === 1 ? 'fix' : 'fixes'} suggested`}
          </span>
        </div>
        <div className="flex items-center gap-1 text-xs font-normal text-muted-foreground">
          <span className="hidden sm:inline">{isOpen ? 'Hide' : 'Details'}</span>
          <ChevronDown
            aria-hidden="true"
            className={cn('size-3.5 transition-transform duration-150', isOpen && 'rotate-180')}
          />
        </div>
      </button>

      {isOpen && (
        <div className="space-y-3 border-t border-border p-3 text-xs">
          {issues.length === 0 ? (
            <div className="flex items-start gap-2 rounded-xs bg-tint-green/40 p-2.5 text-foreground">
              <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-foreground" />
              <p className="font-normal leading-relaxed">
                All 8 ATS checks are passing. Your resume structure, headings, dates, and bullets meet standard parseability criteria.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {issues.map((check) => {
                const isFail = check.status === 'fail';
                return (
                  <div
                    key={check.id}
                    className="space-y-1.5 rounded-xs border border-border/80 bg-muted/20 p-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {isFail ? (
                          <AlertCircle aria-hidden="true" className="size-3.5 shrink-0 text-destructive" />
                        ) : (
                          <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0 text-foreground" />
                        )}
                        <span className="font-normal text-foreground">{check.label}</span>
                      </div>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[11px] font-normal',
                          isFail ? 'bg-tint-pink text-foreground' : 'bg-tint-yellow text-foreground'
                        )}
                      >
                        {isFail ? 'Fix needed' : 'Suggested'}
                      </span>
                    </div>
                    <p className="font-normal text-muted-foreground leading-relaxed">{check.detail}</p>
                    {check.fix && (
                      <div className="rounded-xs border border-border/40 bg-card px-2.5 py-1.5 font-normal text-foreground">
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
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowPassing((prev) => !prev)}
                className="cursor-pointer text-[11px] font-normal text-muted-foreground underline-offset-2 hover:underline"
              >
                {showPassing ? 'Hide passed checks' : `Show ${passing.length} passed checks`}
              </button>
              {showPassing && (
                <ul className="mt-2 space-y-1.5 pl-1">
                  {passing.map((check) => (
                    <li key={check.id} className="flex items-start gap-1.5 text-muted-foreground">
                      <Check aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-foreground" />
                      <div>
                        <span className="font-normal text-foreground">{check.label}: </span>
                        <span className="font-normal">{check.detail}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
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
  jobDescription,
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
      <AtsCheckPanel resume={resume} jobDescription={jobDescription} />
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
export function ResumePreview({ resume }: { resume: TailoredResume }) {
  const skills = clean(resume.skills);
  const h = 'mt-5 mb-1.5 text-xs font-semibold tracking-wider text-foreground uppercase';
  return (
    <article className="break-words p-5 font-serif text-sm leading-relaxed text-foreground sm:p-7">
      {resume.name && <h3 className="text-center text-xl font-semibold">{resume.name}</h3>}
      {resume.headline && <p className="text-center">{resume.headline}</p>}
      {resume.contact.length > 0 && <p className="text-center text-muted-foreground">{resume.contact.join('  |  ')}</p>}
      {resume.summary.trim() && (<><h4 className={h}>Summary</h4><p>{resume.summary}</p></>)}
      {skills.length > 0 && (<><h4 className={h}>Skills</h4><p>{skills.join(', ')}</p></>)}
      {resume.experience.length > 0 && <h4 className={h}>Experience</h4>}
      {resume.experience.map((e, i) => (
        <section key={i} className="mb-3">
          <p className="flex flex-wrap justify-between gap-x-3">
            <span className="font-semibold">{heading(e)}</span>
            <span className="text-muted-foreground">{dates(e)}</span>
          </p>
          {e.location && <p className="italic">{e.location}</p>}
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {clean(e.bullets).map((b, j) => <li key={j}>{b}</li>)}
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
          <ul className="list-disc space-y-0.5 pl-5">{clean(x.items).map((b, j) => <li key={j}>{b}</li>)}</ul>
        </section>
      ))}
      {(resume.details?.length ?? 0) > 0 && (<><h4 className={h}>Personal details</h4><ul className="list-disc space-y-0.5 pl-5">{resume.details!.map((d, j) => <li key={j}>{d}</li>)}</ul></>)}
    </article>
  );
}

const KIND_TITLE: Record<TailorEdit['kind'], string> = { summary: 'Summary rewritten', skills: 'Skills reordered', order: 'Bullets reordered', rewrite: 'Bullet reworded' };

/**
 * What tailoring changed, edit by edit, with the before and after; and what the check refused (the original was kept).
 * `changes` is the one-line list an older API (or a reopened draft) has instead of `edits`.
 */
export function TailorChanges({ edits, changes, rejected, notes }: { edits: TailorEdit[]; changes: string[]; rejected: string[]; notes: string[] }) {
  const empty = !edits.length && !changes.length;
  return (
    <div className="space-y-4 p-4 text-sm">
      {empty ? (
        <p className="text-muted-foreground">Nothing needed changing: your resume already leads with what this posting asks for. Every section is as you wrote it.</p>
      ) : (
        <p className="text-muted-foreground">Only these parts changed. Every other section, role and bullet is exactly as in your resume.</p>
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
                  <p className="rounded-xs bg-tint-green px-2 py-1 text-foreground"><span className="sr-only">After: </span>{e.after}</p>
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
      {rejected.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">Suggestions refused because your resume does not support them ({rejected.length})</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 break-words text-muted-foreground">{rejected.map((r, i) => <li key={i}>{r}</li>)}</ul>
        </details>
      )}
    </div>
  );
}
