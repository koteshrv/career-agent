import type { TailoredResume } from './tailoredResume.ts';
import { resumeText } from './tailoredResume.ts';
import { hasSkill } from './matchEstimate.ts';
import { parseQuery, SKILLS } from './nlquery.ts';

/**
 * Weights for each ATS parseability check. Sums to 100.
 * - contact_info: 15 (essential for recruiter outreach)
 * - section_headings: 15 (critical for ATS section extraction)
 * - roles_and_dates: 15 (timeline parsing, title/company extraction)
 * - bullet_quality: 15 (bullet structure, action verbs, length)
 * - resume_length: 10 (conciseness and standard 1-2 page sizing)
 * - parser_safety: 10 (avoiding control chars, emojis, or encoding breaks)
 * - skills_list: 10 (skills section completeness and deduplication)
 * - keyword_coverage: 10 (alignment with job description terms)
 */
export const ATS_WEIGHTS = {
  contact_info: 15,
  section_headings: 15,
  roles_and_dates: 15,
  bullet_quality: 15,
  resume_length: 10,
  parser_safety: 10,
  skills_list: 10,
  keyword_coverage: 10,
} as const;

export type AtsCheckId = keyof typeof ATS_WEIGHTS;
export type AtsCheckStatus = 'pass' | 'warn' | 'fail';

export interface AtsCheck {
  id: AtsCheckId;
  label: string;
  explanation: string;
  status: AtsCheckStatus;
  detail: string;
  fix: string;
}

export interface AtsScoreOptions {
  jobDescription?: string;
  company?: string;
  jobTitle?: string;
}

export interface AtsScoreResult {
  score: number;
  checks: AtsCheck[];
}

export const ATS_EXPLANATIONS: Record<AtsCheckId, string> = {
  contact_info: 'Recruiters and ATS parsers need an email, phone number, and location or profile link to contact you.',
  section_headings: 'Standard headings (Summary, Experience, Education, Skills) help ATS software catalog your background.',
  roles_and_dates: 'Specify clear titles, employers, and standard date formats (e.g. Jan 2022 – Present) so parsers can build your timeline.',
  bullet_quality: 'Start bullets with strong action verbs and keep them under 35 words for fast human and automated scanning.',
  resume_length: 'Keep your resume within standard 1–2 page length (150–950 words) with a concise summary under 80 words.',
  parser_safety: 'Avoid emojis, control characters, and unsupported symbols that can break plain-text ATS extraction.',
  skills_list: 'List at least 3 distinct technical and domain skills in a dedicated skills section without duplicate entries.',
  keyword_coverage: 'Heuristic keyword match against key skills from the job description. Tailor terms naturally in your text.',
};

const ACTION_VERBS = new Set([
  // Leadership & Direction
  'led', 'managed', 'directed', 'spearheaded', 'orchestrated', 'guided', 'mentored', 'supervised', 'championed', 'oversaw', 'chaired', 'founded', 'co-founded', 'navigated', 'steered', 'coached', 'trained', 'governed', 'recruited', 'hired',
  'lead', 'manage', 'direct', 'spearhead', 'orchestrate', 'guide', 'mentor', 'supervise', 'champion', 'oversee', 'coach', 'train', 'hire', 'recruit',
  // Engineering, Development & Architecture
  'built', 'developed', 'engineered', 'architected', 'designed', 'implemented', 'constructed', 'programmed', 'coded', 'created', 'authored', 'prototyped', 'deployed', 'migrated', 'refactored', 'configured', 'integrated', 'maintained', 'automated', 'scaled', 'shipped', 'debugged', 'tested', 'benchmarked', 'containerized', 'virtualized', 'provisioned', 'instrumented', 'monitored',
  'build', 'develop', 'engineer', 'architect', 'design', 'implement', 'construct', 'program', 'code', 'create', 'author', 'prototype', 'deploy', 'migrate', 'refactor', 'configure', 'integrate', 'maintain', 'automate', 'scale', 'ship', 'debug', 'test',
  // Delivery & Execution
  'delivered', 'launched', 'executed', 'produced', 'released', 'rolled', 'published', 'established', 'initiated', 'formulated', 'streamlined', 'simplified', 'accelerated', 'transformed', 'delivered', 'secured',
  'deliver', 'launch', 'execute', 'produce', 'release', 'publish', 'establish', 'initiate', 'formulate', 'streamline', 'simplify', 'accelerate', 'transform', 'secure',
  // Optimization & Improvements
  'optimized', 'improved', 'reduced', 'increased', 'boosted', 'enhanced', 'maximized', 'minimized', 'cut', 'lowered', 'elevated', 'doubled', 'tripled', 'upgraded', 'overhauled', 'revamped', 'resolved', 'troubleshot', 'fixed', 'audited', 'mitigated', 'standardized', 'consolidated',
  'optimize', 'improve', 'reduce', 'increase', 'boost', 'enhance', 'maximize', 'minimize', 'upgrade', 'overhaul', 'revamp', 'resolve', 'audit', 'mitigate', 'standardize',
  // Research & Analysis
  'analyzed', 'evaluated', 'researched', 'investigated', 'identified', 'discovered', 'measured', 'benchmarked', 'assessed', 'modeled', 'mapped', 'forecasted', 'diagnosed', 'synthesized', 'surveyed',
  'analyze', 'evaluate', 'research', 'investigate', 'identify', 'measure', 'assess', 'model', 'forecast', 'diagnose',
  // Collaboration & Operations
  'collaborated', 'partnered', 'coordinated', 'negotiated', 'liaised', 'presented', 'documented', 'facilitated', 'drove', 'aligned', 'advocated', 'communicated', 'supported', 'conducted', 'administered',
  'collaborate', 'partner', 'coordinate', 'negotiate', 'present', 'document', 'facilitate', 'drive', 'align', 'support', 'conduct', 'administer'
]);

const MONTH_NAMES: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

interface ParsedRoleDate {
  year: number;
  month: number;
  isCurrent: boolean;
  format: 'year-only' | 'month-year-text' | 'month-year-num' | 'current';
}

function parseRoleDate(raw: string): ParsedRoleDate | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^(?:present|current|now)$/i.test(s)) {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1, isCurrent: true, format: 'current' };
  }
  // YYYY
  const yearMatch = s.match(/^(\d{4})$/);
  if (yearMatch) {
    return { year: Number(yearMatch[1]), month: 1, isCurrent: false, format: 'year-only' };
  }
  // Month name YYYY (e.g. Jan 2020, January 2020)
  const monthTextMatch = s.match(/^([A-Za-z]+)[.,]?\s+(\d{4})$/);
  if (monthTextMatch) {
    const m = MONTH_NAMES[monthTextMatch[1].toLowerCase()];
    if (m) {
      return { year: Number(monthTextMatch[2]), month: m, isCurrent: false, format: 'month-year-text' };
    }
  }
  // MM/YYYY or MM-YYYY
  const numMonthMatch1 = s.match(/^(\d{1,2})[/-](\d{4})$/);
  if (numMonthMatch1) {
    const m = Number(numMonthMatch1[1]);
    if (m >= 1 && m <= 12) {
      return { year: Number(numMonthMatch1[2]), month: m, isCurrent: false, format: 'month-year-num' };
    }
  }
  // YYYY-MM or YYYY/MM
  const numMonthMatch2 = s.match(/^(\d{4})[/-](\d{1,2})$/);
  if (numMonthMatch2) {
    const m = Number(numMonthMatch2[2]);
    if (m >= 1 && m <= 12) {
      return { year: Number(numMonthMatch2[1]), month: m, isCurrent: false, format: 'month-year-num' };
    }
  }
  return null;
}

/** Check contact information: email, phone, location/links. */
function checkContactInfo(resume: TailoredResume): AtsCheck {
  const contactItems = (resume.contact ?? []).map((s) => s.trim()).filter(Boolean);
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
  const phoneRegex = /(?:\+?\d[\d\s\-().]{6,}\d)/;
  const linkRegex = /(?:https?:\/\/|www\.|linkedin\.com|github\.com)/i;

  const hasEmail = contactItems.some((s) => emailRegex.test(s));
  const hasPhone = contactItems.some((s) => phoneRegex.test(s));
  const hasLocationOrLink = contactItems.some(
    (s) => linkRegex.test(s) || (!emailRegex.test(s) && !phoneRegex.test(s) && s.length >= 2)
  );

  if (hasEmail && hasPhone && hasLocationOrLink) {
    return {
      id: 'contact_info',
      explanation: ATS_EXPLANATIONS.contact_info,
      label: 'Contact information',
      status: 'pass',
      detail: 'Email, phone number, and location or professional profile link are present.',
      fix: '',
    };
  }

  const missing: string[] = [];
  if (!hasEmail) missing.push('email');
  if (!hasPhone) missing.push('phone');
  if (!hasLocationOrLink) missing.push('location or profile link');

  if (!hasEmail) {
    return {
      id: 'contact_info',
      explanation: ATS_EXPLANATIONS.contact_info,
      label: 'Contact information',
      status: 'fail',
      detail: `Missing critical contact details: ${missing.join(', ')}.`,
      fix: 'Add a valid email address and phone number so recruiters can reach you.',
    };
  }

  return {
    id: 'contact_info',
    explanation: ATS_EXPLANATIONS.contact_info,
    label: 'Contact information',
    status: 'warn',
    detail: `Missing recommended contact details: ${missing.join(', ')}.`,
    fix: `Add your ${missing.join(' and ')} to help recruiters contact and locate you.`,
  };
}

/** Check standard section headings: Experience, Education, Skills, Summary. */
function checkSectionHeadings(resume: TailoredResume): AtsCheck {
  const hasSummary = Boolean(resume.summary && resume.summary.trim().length > 0);
  const hasExperience = Boolean(resume.experience && resume.experience.length > 0);
  const hasEducation = Boolean(resume.education && resume.education.length > 0);
  const hasSkills = Boolean(resume.skills && resume.skills.some((s) => s.trim().length > 0));

  const present: string[] = [];
  const missing: string[] = [];

  if (hasSummary) present.push('Summary'); else missing.push('Summary');
  if (hasExperience) present.push('Experience'); else missing.push('Experience');
  if (hasEducation) present.push('Education'); else missing.push('Education');
  if (hasSkills) present.push('Skills'); else missing.push('Skills');

  if (missing.length === 0) {
    return {
      id: 'section_headings',
      explanation: ATS_EXPLANATIONS.section_headings,
      label: 'Standard section headings',
      status: 'pass',
      detail: 'All standard sections (Summary, Experience, Education, Skills) are present and populated.',
      fix: '',
    };
  }

  if (!hasExperience || missing.length >= 2) {
    return {
      id: 'section_headings',
      explanation: ATS_EXPLANATIONS.section_headings,
      label: 'Standard section headings',
      status: 'fail',
      detail: `Missing key section(s): ${missing.join(', ')}.`,
      fix: `Add standard headings for ${missing.join(', ')} to ensure ATS parsers recognize your qualifications.`,
    };
  }

  return {
    id: 'section_headings',
    explanation: ATS_EXPLANATIONS.section_headings,
    label: 'Standard section headings',
    status: 'warn',
    detail: `Missing optional standard section: ${missing.join(', ')}.`,
    fix: `Add a ${missing.join(', ')} section to provide a complete profile for automated screening.`,
  };
}

/** Check roles: title, company, parseable dates, format consistency, and gaps > 12 months. */
function checkRolesAndDates(resume: TailoredResume): AtsCheck {
  const experience = resume.experience ?? [];
  if (experience.length === 0) {
    return {
      id: 'roles_and_dates',
      explanation: ATS_EXPLANATIONS.roles_and_dates,
      label: 'Role details, dates, and timeline',
      status: 'fail',
      detail: 'No work experience entries found.',
      fix: 'Add at least one work experience role with company, title, dates, and bullets.',
    };
  }

  const missingTitleOrCompany: string[] = [];
  const unparseableDates: string[] = [];
  const dateFormats = new Set<'year-only' | 'month-year-text' | 'month-year-num'>();

  interface ValidatedRole {
    company: string;
    start: ParsedRoleDate;
    end: ParsedRoleDate;
  }
  const parsedRoles: ValidatedRole[] = [];

  for (let i = 0; i < experience.length; i++) {
    const role = experience[i];
    const roleLabel = role.title || role.company || `Role #${i + 1}`;
    if (!role.title?.trim() || !role.company?.trim()) {
      missingTitleOrCompany.push(roleLabel);
    }
    const pStart = parseRoleDate(role.start);
    const pEnd = parseRoleDate(role.end);

    if (!pStart || !pEnd) {
      unparseableDates.push(`${roleLabel} (${role.start || 'empty'} – ${role.end || 'empty'})`);
    } else {
      if (pStart.format !== 'current') dateFormats.add(pStart.format);
      if (pEnd.format !== 'current') dateFormats.add(pEnd.format);
      parsedRoles.push({ company: role.company || roleLabel, start: pStart, end: pEnd });
    }
  }

  if (missingTitleOrCompany.length > 0) {
    return {
      id: 'roles_and_dates',
      explanation: ATS_EXPLANATIONS.roles_and_dates,
      label: 'Role details, dates, and timeline',
      status: 'fail',
      detail: `Missing title or company in: ${missingTitleOrCompany.join(', ')}.`,
      fix: 'Ensure every experience entry clearly specifies both the job title and employer name.',
    };
  }

  if (unparseableDates.length > 0) {
    return {
      id: 'roles_and_dates',
      explanation: ATS_EXPLANATIONS.roles_and_dates,
      label: 'Role details, dates, and timeline',
      status: 'fail',
      detail: `Unparseable date format in: ${unparseableDates.join('; ')}.`,
      fix: "Use standard date formats (e.g., 'Jan 2021 – Present' or '2020 – 2023').",
    };
  }

  if (dateFormats.size > 1) {
    return {
      id: 'roles_and_dates',
      explanation: ATS_EXPLANATIONS.roles_and_dates,
      label: 'Role details, dates, and timeline',
      status: 'warn',
      detail: `Dates use mixed formatting styles across roles (${Array.from(dateFormats).join(', ')}).`,
      fix: "Standardize dates to one format across all roles (e.g. all 'Jan 2022' or all '2022').",
    };
  }

  // Check unexplained gaps over 12 months between consecutive roles
  // Sort roles chronologically by start date
  const sorted = [...parsedRoles].sort((a, b) => {
    const aVal = a.start.year * 12 + a.start.month;
    const bVal = b.start.year * 12 + b.start.month;
    return aVal - bVal;
  });

  const gaps: string[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const prevEnd = sorted[i].end;
    const nextStart = sorted[i + 1].start;
    const prevEndMonths = prevEnd.year * 12 + prevEnd.month;
    const nextStartMonths = nextStart.year * 12 + nextStart.month;
    const diffMonths = nextStartMonths - prevEndMonths;

    if (diffMonths > 12) {
      gaps.push(`${diffMonths} months between ${sorted[i].company} and ${sorted[i + 1].company}`);
    }
  }

  if (gaps.length > 0) {
    return {
      id: 'roles_and_dates',
      explanation: ATS_EXPLANATIONS.roles_and_dates,
      label: 'Role details, dates, and timeline',
      status: 'warn',
      detail: `Timeline gap over 12 months detected: ${gaps.join('; ')}.`,
      fix: 'If this was an intentional career break, consulting, or study, consider adding a brief line so recruiters understand the gap.',
    };
  }

  return {
    id: 'roles_and_dates',
    explanation: ATS_EXPLANATIONS.roles_and_dates,
    label: 'Role details, dates, and timeline',
    status: 'pass',
    detail: 'All roles have titles, employers, consistent dates, and a continuous timeline.',
    fix: '',
  };
}

/** Check bullet quality: 2+ bullets per role, start with verb, <= 35 words, no empty bullets. */
function checkBulletQuality(resume: TailoredResume): AtsCheck {
  const experience = resume.experience ?? [];
  if (experience.length === 0) {
    return {
      id: 'bullet_quality',
      explanation: ATS_EXPLANATIONS.bullet_quality,
      label: 'Bullet point quality',
      status: 'fail',
      detail: 'No experience bullets found.',
      fix: 'Add descriptive bullets detailing achievements for each role.',
    };
  }

  let totalBullets = 0;
  let emptyBullets = 0;
  let rolesUnderTwoBullets = 0;
  let bulletsOver35Words = 0;
  let bulletsNotStartingWithVerb = 0;

  for (const role of experience) {
    const rawBullets = role.bullets ?? [];
    const validBullets = rawBullets.map((b) => b.trim()).filter(Boolean);
    const hasEmpty = rawBullets.some((b) => !b.trim());

    if (hasEmpty) emptyBullets++;
    if (validBullets.length < 2) rolesUnderTwoBullets++;

    for (const b of validBullets) {
      totalBullets++;
      const words = b.split(/\s+/).filter(Boolean);
      if (words.length > 35) bulletsOver35Words++;

      // Strip leading bullet markers or numbers if any
      const cleanedText = b.replace(/^[\s\-*•·—–\d.)]+/, '').trim();
      const firstWordMatch = cleanedText.match(/^([a-zA-Z]+(?:-[a-zA-Z]+)?)/);
      const firstWord = firstWordMatch ? firstWordMatch[1].toLowerCase() : '';
      if (!firstWord || !ACTION_VERBS.has(firstWord)) {
        bulletsNotStartingWithVerb++;
      }
    }
  }

  if (emptyBullets > 0) {
    return {
      id: 'bullet_quality',
      explanation: ATS_EXPLANATIONS.bullet_quality,
      label: 'Bullet point quality',
      status: 'fail',
      detail: `Contains ${emptyBullets} blank bullet point(s).`,
      fix: 'Remove blank bullet lines from your experience section.',
    };
  }

  if (rolesUnderTwoBullets > 0) {
    return {
      id: 'bullet_quality',
      explanation: ATS_EXPLANATIONS.bullet_quality,
      label: 'Bullet point quality',
      status: 'warn',
      detail: `${rolesUnderTwoBullets} role(s) have fewer than 2 bullets.`,
      fix: 'Provide at least 2 bullets per role to give ATS parsers enough context on your contributions.',
    };
  }

  if (bulletsOver35Words > 0) {
    return {
      id: 'bullet_quality',
      explanation: ATS_EXPLANATIONS.bullet_quality,
      label: 'Bullet point quality',
      status: 'warn',
      detail: `${bulletsOver35Words} bullet(s) exceed 35 words.`,
      fix: 'Shorten long bullets to under 35 words for better readability and parsing.',
    };
  }

  if (bulletsNotStartingWithVerb > 0) {
    return {
      id: 'bullet_quality',
      explanation: ATS_EXPLANATIONS.bullet_quality,
      label: 'Bullet point quality',
      status: 'warn',
      detail: `${bulletsNotStartingWithVerb} of ${totalBullets} bullet(s) do not start with a recognized action verb.`,
      fix: 'Begin each bullet with a strong action verb (e.g., Developed, Orchestrated, Optimized).',
    };
  }

  return {
    id: 'bullet_quality',
    explanation: ATS_EXPLANATIONS.bullet_quality,
    label: 'Bullet point quality',
    status: 'pass',
    detail: `All ${totalBullets} bullets across ${experience.length} role(s) start with action verbs and stay under 35 words.`,
    fix: '',
  };
}

/** Check length: summary under ~80 words, total roughly 1-2 pages (150-950 words). */
function checkLength(resume: TailoredResume): AtsCheck {
  const summaryWords = resume.summary ? resume.summary.trim().split(/\s+/).filter(Boolean).length : 0;
  const fullText = resumeText(resume);
  const totalWords = fullText.trim().split(/\s+/).filter(Boolean).length;

  if (totalWords < 80) {
    return {
      id: 'resume_length',
      explanation: ATS_EXPLANATIONS.resume_length,
      label: 'Resume length',
      status: 'fail',
      detail: `Resume is too short (${totalWords} words). A standard resume is 250–900 words (1–2 pages).`,
      fix: 'Expand on your responsibilities, key projects, and accomplishments.',
    };
  }

  if (summaryWords > 80) {
    return {
      id: 'resume_length',
      explanation: ATS_EXPLANATIONS.resume_length,
      label: 'Resume length',
      status: 'warn',
      detail: `Summary is ${summaryWords} words (recommended: under 80 words).`,
      fix: 'Condense your summary to under 80 words to keep it punchy for recruiters and parsers.',
    };
  }

  if (totalWords < 150) {
    return {
      id: 'resume_length',
      explanation: ATS_EXPLANATIONS.resume_length,
      label: 'Resume length',
      status: 'warn',
      detail: `Resume is brief (~${totalWords} words, under 1 page).`,
      fix: 'Add more details to your achievements and skills to reach standard 1-page length (250–450 words).',
    };
  }

  if (totalWords > 1000) {
    return {
      id: 'resume_length',
      explanation: ATS_EXPLANATIONS.resume_length,
      label: 'Resume length',
      status: totalWords > 1400 ? 'fail' : 'warn',
      detail: `Resume is ~${totalWords} words (likely exceeds standard 2-page length).`,
      fix: 'Trim older or less relevant bullets to keep your resume within 1–2 pages (under 950 words).',
    };
  }

  return {
    id: 'resume_length',
    explanation: ATS_EXPLANATIONS.resume_length,
    label: 'Resume length',
    status: 'pass',
    detail: `Total length is ~${totalWords} words (1–2 pages) with a concise summary (${summaryWords} words).`,
    fix: '',
  };
}

/** Check special characters likely to break parsers (control codes, emojis, zero-width chars). */
function checkParserSafety(resume: TailoredResume): AtsCheck {
  const fullText = resumeText(resume);

  // Control characters except tab and newline
  const controlCharsRegex = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
  // Emojis / pictographs
  const emojiRegex = /(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})/u;
  // Zero-width spaces, BOM, box-drawing characters, private use area
  const problematicCharsRegex = /[\u200B-\u200D\uFEFF\u2500-\u257F\uE000-\uF8FF]/;

  const foundIssues: string[] = [];
  if (controlCharsRegex.test(fullText)) foundIssues.push('unsupported control characters');
  if (emojiRegex.test(fullText)) foundIssues.push('emojis or decorative pictographs');
  if (problematicCharsRegex.test(fullText)) foundIssues.push('zero-width or non-standard unicode symbols');

  if (foundIssues.length > 0) {
    return {
      id: 'parser_safety',
      explanation: ATS_EXPLANATIONS.parser_safety,
      label: 'Parser safety and characters',
      status: 'fail',
      detail: `Found parser-breaking characters: ${foundIssues.join(', ')}.`,
      fix: 'Remove emojis, exotic symbols, and control characters to ensure ATS text extractors process your resume cleanly.',
    };
  }

  return {
    id: 'parser_safety',
    explanation: ATS_EXPLANATIONS.parser_safety,
    label: 'Parser safety and characters',
    status: 'pass',
    detail: 'Clean plain text: no tables, columns, emojis, or parser-breaking symbols found.',
    fix: '',
  };
}

/** Check skills list: present, sufficient, and deduplicated. */
function checkSkillsList(resume: TailoredResume): AtsCheck {
  const rawSkills = resume.skills ?? [];
  const cleanSkills = rawSkills.map((s) => s.trim()).filter(Boolean);

  if (cleanSkills.length === 0) {
    return {
      id: 'skills_list',
      explanation: ATS_EXPLANATIONS.skills_list,
      label: 'Skills list and deduplication',
      status: 'fail',
      detail: 'No skills listed in the resume.',
      fix: 'Add a list of relevant technical and domain skills.',
    };
  }

  const seen = new Set<string>();
  const duplicates = new Set<string>();

  for (const s of cleanSkills) {
    const normalized = s.toLowerCase();
    if (seen.has(normalized)) {
      duplicates.add(s);
    } else {
      seen.add(normalized);
    }
  }

  if (duplicates.size > 0) {
    return {
      id: 'skills_list',
      explanation: ATS_EXPLANATIONS.skills_list,
      label: 'Skills list and deduplication',
      status: 'warn',
      detail: `Duplicate skill(s) detected: ${Array.from(duplicates).join(', ')}.`,
      fix: 'Remove repeated skills to keep the skills section clean and concise.',
    };
  }

  if (cleanSkills.length < 3) {
    return {
      id: 'skills_list',
      explanation: ATS_EXPLANATIONS.skills_list,
      label: 'Skills list and deduplication',
      status: 'warn',
      detail: `Only ${cleanSkills.length} skill(s) listed.`,
      fix: 'List at least 3 to 6 key skills to help automated screening match your background.',
    };
  }

  return {
    id: 'skills_list',
    explanation: ATS_EXPLANATIONS.skills_list,
    label: 'Skills list and deduplication',
    status: 'pass',
    detail: `${cleanSkills.length} distinct skills listed with no duplicates.`,
    fix: '',
  };
}

const STOP_WORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and', 'any', 'are', 'aren',
  'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below', 'between', 'both', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'doing', 'down', 'during', 'each', 'few', 'for', 'from',
  'further', 'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'herself', 'him', 'himself',
  'his', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself', 'just', 'me', 'more', 'most',
  'my', 'myself', 'no', 'nor', 'not', 'now', 'of', 'off', 'on', 'once', 'only', 'or', 'other', 'our',
  'ours', 'ourselves', 'out', 'over', 'own', 'same', 'she', 'should', 'so', 'some', 'than', 'that',
  'the', 'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these', 'they', 'this', 'those',
  'through', 'to', 'too', 'under', 'until', 'up', 'very', 'was', 'we', 'were', 'what', 'when', 'where',
  'which', 'while', 'who', 'whom', 'why', 'will', 'with', 'would', 'you', 'your', 'yours', 'yourself', 'yourselves'
]);

const GENERIC_JOB_WORDS = new Set([
  'such', 'test', 'services', 'service', 'build', 'building', 'work', 'working',
  'team', 'teams', 'role', 'roles', 'job', 'jobs', 'position', 'positions',
  'experience', 'years', 'year', 'skill', 'skills', 'responsibilities', 'responsibility',
  'requirements', 'requirement', 'qualifications', 'qualification', 'candidate', 'candidates',
  'looking', 'hiring', 'opportunity', 'opportunities', 'company', 'client', 'clients',
  'help', 'ensure', 'ensuring', 'support', 'supporting', 'deliver', 'delivering',
  'maintain', 'maintaining', 'develop', 'developing', 'design', 'designing',
  'provide', 'providing', 'collaborate', 'collaborating', 'create', 'creating',
  'ability', 'strong', 'good', 'plus', 'preferred', 'required', 'must', 'have',
  'including', 'across', 'using', 'used', 'related', 'similar', 'knowledge',
  'proficient', 'proficiency', 'understanding', 'hands', 'hands-on', 'environment',
  'solutions', 'solution', 'products', 'product', 'project', 'projects', 'business',
  'stakeholders', 'stakeholder', 'communication', 'leadership', 'management',
  'process', 'processes', 'standards', 'best', 'practices', 'practice', 'high', 'quality',
  'degree', 'bachelor', 'master', 'education', 'apply', 'joining', 'immediate',
  'location', 'salary', 'package', 'ctc', 'lpa', 'remote', 'hybrid', 'office',
  'cisco'
]);

const CANONICAL_ALIASES = new Map<string, string[]>();
for (const [alias, canon] of SKILLS.entries()) {
  const list = CANONICAL_ALIASES.get(canon) ?? [canon];
  if (!list.includes(alias)) list.push(alias);
  CANONICAL_ALIASES.set(canon, list);
}
// Ensure 'go' is recognized as an alias of 'golang' for resume skill matching
const goAliases = CANONICAL_ALIASES.get('golang') ?? ['golang'];
if (!goAliases.includes('go')) goAliases.push('go');
CANONICAL_ALIASES.set('golang', goAliases);

/** Check keyword coverage against target job description (if provided). */
function checkKeywordCoverage(
  resume: TailoredResume,
  jobDescription?: string,
  context?: { company?: string; jobTitle?: string }
): AtsCheck {
  if (!jobDescription || !jobDescription.trim()) {
    return {
      id: 'keyword_coverage',
      explanation: ATS_EXPLANATIONS.keyword_coverage,
      label: 'Target keyword coverage',
      status: 'pass',
      detail: 'No target job description provided; general ATS checks evaluated.',
      fix: 'Paste a target job description to verify keyword alignment.',
    };
  }

  // Words from company name and job title to drop
  const dropWords = new Set<string>();
  const addTokens = (str?: string) => {
    if (!str) return;
    const words = str.toLowerCase().match(/[a-z0-9+#.]+/g) ?? [];
    for (const w of words) {
      if (w.length >= 2) dropWords.add(w);
    }
  };
  addTokens(context?.company);
  addTokens(context?.jobTitle);

  // Common company introduction patterns in the first lines (e.g., "At Cisco,", "About Cisco:")
  const snippet = jobDescription.slice(0, 300);
  const companyPatterns = snippet.match(/\b(?:at|about|join|with)\s+([A-Za-z0-9]+)\b|\b([A-Za-z0-9]+)\s+(?:is hiring|is looking|careers|systems|inc|llc|corp)\b/gi) ?? [];
  for (const m of companyPatterns) {
    const parts = m.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    for (const p of parts) {
      if (p.length >= 3 && !['about', 'join', 'with', 'systems', 'careers'].includes(p)) {
        dropWords.add(p);
      }
    }
  }

  // Extract skills from JD using nlquery parser
  const parsedJd = parseQuery(jobDescription);
  const rawSkills = parsedJd.filters.skills ?? [];

  // Filter skills: drop stopwords, generic words, and company/title words
  const targetTerms: string[] = [];
  const seenTerms = new Set<string>();

  for (const skill of rawSkills) {
    const s = skill.toLowerCase().trim();
    if (!s || seenTerms.has(s)) continue;
    seenTerms.add(s);
    if (STOP_WORDS.has(s)) continue;
    if (GENERIC_JOB_WORDS.has(s)) continue;
    if (dropWords.has(s)) continue;
    const parts = s.split(/\s+/);
    if (parts.some((p) => dropWords.has(p))) continue;
    targetTerms.push(skill);
  }

  // If fewer than ~4 real keywords can be extracted, skip the check rather than score noise
  if (targetTerms.length < 4) {
    return {
      id: 'keyword_coverage',
      explanation: ATS_EXPLANATIONS.keyword_coverage,
      label: 'Target keyword coverage',
      status: 'pass',
      detail: targetTerms.length === 0
        ? 'Fewer than 4 specific skills or technologies identified in the job description; check skipped rather than scoring noise.'
        : `Only ${targetTerms.length} technical keyword(s) (${targetTerms.join(', ')}) identified in the job description; check skipped rather than scoring noise.`,
      fix: '',
    };
  }

  const resumeSkills = resume.skills ?? [];
  const fullText = resumeText(resume);
  const parsedResume = parseQuery(fullText);
  const resumeExtractedSkills = new Set(parsedResume.filters.skills ?? []);

  const matched: string[] = [];
  const missing: string[] = [];

  for (const term of targetTerms) {
    const termLower = term.toLowerCase();
    const aliases = CANONICAL_ALIASES.get(termLower) ?? [termLower];

    let isMatch = false;
    for (const alias of aliases) {
      if (hasSkill(resumeSkills, alias)) {
        isMatch = true;
        break;
      }
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(fullText)) {
        isMatch = true;
        break;
      }
    }

    if (!isMatch && resumeExtractedSkills.has(termLower)) {
      isMatch = true;
    }

    if (isMatch) {
      matched.push(term);
    } else {
      missing.push(term);
    }
  }

  const coverageRatio = matched.length / targetTerms.length;
  const coveragePercent = Math.round(coverageRatio * 100);

  if (coverageRatio >= 0.7) {
    return {
      id: 'keyword_coverage',
      explanation: ATS_EXPLANATIONS.keyword_coverage,
      label: 'Target keyword coverage',
      status: 'pass',
      detail: `${matched.length} of ${targetTerms.length} target keywords matched (${coveragePercent}%).${missing.length > 0 ? ` Missing: ${missing.slice(0, 4).join(', ')}.` : ''}`,
      fix: missing.length > 0 ? `Consider incorporating missing skills where applicable: ${missing.slice(0, 3).join(', ')}.` : '',
    };
  }

  if (coverageRatio >= 0.4) {
    return {
      id: 'keyword_coverage',
      explanation: ATS_EXPLANATIONS.keyword_coverage,
      label: 'Target keyword coverage',
      status: 'warn',
      detail: `${matched.length} of ${targetTerms.length} target keywords matched (${coveragePercent}%). Missing: ${missing.slice(0, 6).join(', ')}.`,
      fix: `Incorporate missing keywords relevant to the target role: ${missing.slice(0, 4).join(', ')}.`,
    };
  }

  return {
    id: 'keyword_coverage',
    explanation: ATS_EXPLANATIONS.keyword_coverage,
    label: 'Target keyword coverage',
    status: 'fail',
    detail: `Low target keyword coverage: ${matched.length} of ${targetTerms.length} matched (${coveragePercent}%). Missing: ${missing.slice(0, 6).join(', ')}.`,
    fix: `Tailor your resume to include key required skills: ${missing.slice(0, 5).join(', ')}.`,
  };
}

/**
 * Deterministic ATS parseability scorer for structured resume data.
 * Pure function: no AI, no network, completely deterministic.
 *
 * @param resume Structured resume data
 * @param jobDescriptionOrOptions Optional target job description plain text or options object
 * @param context Optional additional context like company and jobTitle
 * @returns Score (0-100) and detailed checks
 */
export function computeAtsScore(
  resume: TailoredResume,
  jobDescriptionOrOptions?: string | AtsScoreOptions,
  context?: { company?: string; jobTitle?: string }
): AtsScoreResult {
  let jd: string | undefined;
  let ctx: { company?: string; jobTitle?: string } | undefined;

  if (typeof jobDescriptionOrOptions === 'string') {
    jd = jobDescriptionOrOptions;
    ctx = context;
  } else if (jobDescriptionOrOptions && typeof jobDescriptionOrOptions === 'object') {
    jd = jobDescriptionOrOptions.jobDescription;
    ctx = {
      company: jobDescriptionOrOptions.company ?? context?.company,
      jobTitle: jobDescriptionOrOptions.jobTitle ?? context?.jobTitle,
    };
  }

  const rawChecks = [
    checkContactInfo(resume),
    checkSectionHeadings(resume),
    checkRolesAndDates(resume),
    checkBulletQuality(resume),
    checkLength(resume),
    checkParserSafety(resume),
    checkSkillsList(resume),
    checkKeywordCoverage(resume, jd, ctx),
  ];

  const checks: AtsCheck[] = rawChecks.map((c) => ({
    ...c,
    explanation: ATS_EXPLANATIONS[c.id],
  }));

  let totalScore = 0;
  for (const check of checks) {
    const weight = ATS_WEIGHTS[check.id] ?? 10;
    if (check.status === 'pass') {
      totalScore += weight;
    } else if (check.status === 'warn') {
      totalScore += weight * 0.5;
    }
  }

  const score = Math.min(100, Math.max(0, Math.round(totalScore)));

  return { score, checks };
}

export { computeAtsScore as atsScore };
export default computeAtsScore;
