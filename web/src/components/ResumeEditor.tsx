import { useState } from 'react';
import { Field, Textarea } from './ui/field';
import type { ResumeEntry, TailoredResume } from '../lib/tailoredResume';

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
    </article>
  );
}
