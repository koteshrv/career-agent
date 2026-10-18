import type { CandidateProfile } from '../types/profile';

/** The structured resume POST /v1/ai/tailor returns and POST /v1/resume/render typesets (career-agent-api src/saas/resume.ts). */
export interface ResumeEntry { company: string; title: string; location: string; start: string; end: string; bullets: string[] }
export interface ResumeEducation { institution: string; degree: string; field: string; year: string }
export interface TailoredResume {
  name: string;
  headline: string;
  contact: string[];
  summary: string;
  skills: string[];
  experience: ResumeEntry[];
  education: ResumeEducation[];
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
  };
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
