import type { CandidateProfile } from '../types/profile';

/** The structured resume POST /v1/ai/tailor returns and POST /v1/resume/render typesets (career-agent-api src/saas/resume.ts). */
export interface ResumeEntry { company: string; title: string; location: string; start: string; end: string; bullets: string[] }
export interface ResumeEducation { institution: string; degree: string; field: string; year: string }
/** Any other section (projects, certifications, achievements): kept whole by tailoring. */
export interface ResumeSection { title: string; items: string[] }
export type ResumeTemplate =
  | 'classic' | 'modern' | 'compact' | 'india' | 'jake' | 'harvard' | 'executive' | 'minimal'
  | 'awesome' | 'moderncv' | 'sidebar' | 'elegant';
export interface TemplateInfo { value: ResumeTemplate; label: string; hint: string; /** Single column, standard headings: parsed cleanly by applicant tracking systems. */ ats: boolean }
/** The looks POST /v1/resume/render typesets, all real text. Thumbnails: public/resume-templates/<value>.webp. */
export const TEMPLATES: TemplateInfo[] = [
  { value: 'classic', label: 'Classic', hint: 'Serif, centred header, generous spacing.', ats: true },
  { value: 'modern', label: 'Modern', hint: 'Sans, left-aligned header, ruled headings.', ats: true },
  { value: 'compact', label: 'Compact', hint: 'Tighter type and spacing, to fit one page.', ats: true },
  { value: 'jake', label: 'Jake', hint: 'The most-used engineering resume layout: dense, ruled headings, dates on the right.', ats: true },
  { value: 'harvard', label: 'Harvard', hint: 'Plain serif, centred header, the format university career offices recommend.', ats: true },
  { value: 'executive', label: 'Executive', hint: 'Large left-aligned name, roomy spacing, for senior roles.', ats: true },
  { value: 'minimal', label: 'Minimal', hint: 'Sans, no rules, a lot of white space.', ats: true },
  { value: 'india', label: 'India', hint: 'Profile Summary, Key Skills, education before projects, optional personal details.', ats: true },
  { value: 'awesome', label: 'Awesome', hint: 'Sans, coloured name and headings, title and company on one line.', ats: true },
  { value: 'moderncv', label: 'ModernCV', hint: 'Dates in a left column, thin coloured rules, serif body.', ats: true },
  { value: 'elegant', label: 'Elegant', hint: 'Serif, small-caps headings, a thin accent rule, roomy.', ats: true },
  { value: 'sidebar', label: 'Sidebar', hint: 'Two columns: contact, skills and education in a tinted side panel.', ats: false },
];
/** The entry for a template id; an unknown or missing id (older saved look, newer API) falls back to Classic. */
export const templateInfo = (id: unknown): TemplateInfo => TEMPLATES.find((t) => t.value === id) ?? TEMPLATES[0];
/** One edit tailoring made (POST /v1/ai/tailor `edits`). */
export interface TailorEdit { kind: 'summary' | 'skills' | 'order' | 'rewrite' | 'add' | 'remove'; where: string; before: string; after: string }
export interface TailoredResume {
  name: string;
  headline: string;
  contact: string[];
  summary: string;
  skills: string[];
  experience: ResumeEntry[];
  education: ResumeEducation[];
  sections?: ResumeSection[];
  /** Optional personal lines ("Notice period: 30 days"): only what the user chose to show. */
  details?: string[];
  template?: ResumeTemplate;
  paper?: 'a4' | 'us-letter';
}

/** Splits a profile description into bullets: one per line, list markers dropped. */
const bulletsOf = (text: string) => text.split('\n').map((l) => l.replace(/^\s*(?:[-*•·]|\d+[.)])\s*/, '').trim()).filter(Boolean);

/** The profile as a resume, untouched by AI: what renders when tailoring is off or not on this server. */
export function profileResume(p: CandidateProfile): TailoredResume {
  return {
    name: `${p.firstName} ${p.lastName}`.trim(),
    headline: p.headline,
    contact: [p.email, p.phone, p.location, p.linkedinUrl, p.githubUrl, p.portfolioUrl].filter(Boolean),
    summary: p.summary,
    skills: p.skills,
    experience: p.experiences.map((e) => ({
      company: e.company, title: e.role, location: '', start: e.startDate, end: e.current ? 'Present' : e.endDate, bullets: bulletsOf(e.description),
    })),
    education: p.education.map((e) => ({ institution: e.institution, degree: e.degree, field: e.fieldOfStudy, year: e.graduationYear })),
    sections: p.keyAccomplishments?.length ? [{ title: 'Achievements', items: p.keyAccomplishments }] : [],
  };
}

/**
 * The India-style personal lines the profile can fill: notice period, CTC, location, experience. Off by default;
 * the Drafts page adds only the ones the user ticks.
 */
export function personalDetails(p: CandidateProfile): Array<{ key: string; line: string }> {
  const lpa = (n?: number | null) => (n || n === 0 ? `${n} LPA` : '');
  const out = [
    { key: 'notice', line: p.noticePeriodDays || p.noticePeriodDays === 0 ? `Notice period: ${p.noticePeriodDays === 0 ? 'Immediate' : `${p.noticePeriodDays} days`}${p.servingNotice ? ' (serving notice)' : ''}` : '' },
    { key: 'experience', line: p.totalExperienceYears ? `Total experience: ${p.totalExperienceYears} years` : '' },
    { key: 'ctc', line: lpa(p.currentCtcFixedLpa) && `Current CTC: ${lpa((p.currentCtcFixedLpa ?? 0) + (p.currentCtcVariableLpa ?? 0))}` },
    { key: 'expected', line: lpa(p.expectedCtcLpa) && `Expected CTC: ${lpa(p.expectedCtcLpa)}` },
    { key: 'city', line: p.currentCity ? `Current location: ${p.currentCity}` : '' },
    { key: 'preferred', line: p.preferredCities?.length ? `Preferred locations: ${p.preferredCities.join(', ')}` : '' },
  ];
  return out.filter((d) => d.line);
}

/** Plain text, for Copy and the Compare view. */
export function resumeText(r: TailoredResume): string {
  const dates = (e: ResumeEntry) => [e.start, e.end].filter(Boolean).join(' – ');
  return [
    r.name, r.headline, r.contact.join(' · '),
    r.summary && `Summary\n${r.summary}`,
    r.skills.length ? `Skills\n${r.skills.join(', ')}` : '',
    r.experience.length ? `Experience\n${r.experience.map((e) => [[e.title, e.company].filter(Boolean).join(', '), dates(e), ...e.bullets.map((b) => `- ${b}`)].filter(Boolean).join('\n')).join('\n\n')}` : '',
    r.education.length ? `Education\n${r.education.map((e) => [e.institution, e.degree, e.field, e.year].filter(Boolean).join(', ')).join('\n')}` : '',
    ...(r.sections ?? []).map((x) => `${x.title}\n${x.items.map((i) => `- ${i}`).join('\n')}`),
    r.details?.length ? `Personal details\n${r.details.join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
}

/** A saved resume draft's text: the JSON, or null for an older LaTeX draft. */
export function parseResumeDraft(text: string): TailoredResume | null {
  try {
    const r = JSON.parse(text);
    return r && typeof r === 'object' && Array.isArray(r.experience) ? r : null;
  } catch {
    return null;
  }
}
