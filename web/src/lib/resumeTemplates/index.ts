import jake from './jake.tex?raw';
import plain from './plain.tex?raw';
import classic from './classic.tex?raw';

/** Ready-to-use LaTeX resumes for people with none. Licenses and sources: TEMPLATES_LICENSES.md next to this file. */
export interface ResumeTemplate { id: string; name: string; blurb: string; tex: string }

export const RESUME_TEMPLATES: ResumeTemplate[] = [
  { id: 'plain', name: 'Plain', blurb: 'Single column, system fonts, no tables. The safest for applicant tracking systems.', tex: plain },
  { id: 'jake', name: "Jake's resume", blurb: 'The popular one-page engineering layout: ruled section headings, dates on the right.', tex: jake },
  { id: 'classic', name: 'Classic serif', blurb: 'Times-style text with small-caps headings; suits any field.', tex: classic },
];
