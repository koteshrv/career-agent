import { useState } from 'react';
import { Field, Textarea } from './ui/field';
import { cn } from '../lib/utils';
import type { ResumeEntry, TailoredResume, TailorEdit } from '../lib/tailoredResume';

const dates = (e: ResumeEntry) => [e.start, e.end].filter(Boolean).join(' – ');
const heading = (e: ResumeEntry) => [e.title, e.company].filter(Boolean).join(', ');
const clean = (l: string[]) => l.map((s) => s.trim()).filter(Boolean);

/**
 * The tailored resume's wording, editable: summary, skills (comma-separated) and each role's bullets (one per line).
 * Employers, titles and dates stay as tailoring left them, so they keep matching the profile. Bullets split losslessly
 * and the skills text is kept as typed, so nothing is trimmed under the cursor; the server trims before rendering.
 * Give it a new `key` when a different resume is loaded.
 */
export function ResumeEditor({ resume, onChange }: { resume: TailoredResume; onChange: (r: TailoredResume) => void }) {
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
