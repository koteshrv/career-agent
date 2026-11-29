import type { OpenTo } from '../lib/jobQuery';

export interface WorkExperience {
  id: string;
  company: string;
  role: string;
  startDate: string;
  endDate: string;
  current: boolean;
  description: string;
}

export interface Education {
  id: string;
  institution: string;
  degree: string;
  fieldOfStudy: string;
  graduationYear: string;
}

export interface CandidateProfile {
  // Contact & Personal
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  location: string;
  
  // Professional Links
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;

  // Work Authorization. '' = not answered: nothing is assumed for the user.
  workAuthorization: '' | 'INDIAN_CITIZEN' | 'NEED_VISA_ABROAD' | 'US_CITIZEN' | 'PERMANENT_RESIDENT' | 'NEED_SPONSORSHIP' | 'STUDENT_VISA' | 'OTHER';
  requiresSponsorship: boolean;

  // Job-search facts Indian application forms ask for. All optional; CTC figures are in lakhs per annum (LPA).
  currentCtcFixedLpa?: number | null;
  currentCtcVariableLpa?: number | null;
  expectedCtcLpa?: number | null;
  noticePeriodDays?: number | null;
  servingNotice?: boolean;
  /** YYYY-MM-DD, when serving notice. */
  lastWorkingDay?: string;
  noticeBuyout?: boolean;
  currentCity?: string;
  preferredCities?: string[];
  workMode?: '' | 'remote' | 'hybrid' | 'onsite' | 'any';
  totalExperienceYears?: number | null;
  relevantExperienceYears?: number | null;
  /** The years of experience the user will consider in a job (ranking and the Experience filter); unset = total years rounded up, plus or minus 1. */
  yoeRangeMin?: number | null;
  yoeRangeMax?: number | null;
  isFresher?: boolean;
  graduationYear?: string;
  /** Where For you looks: India, remote reach, relocation countries. Unset: the cities and country above decide. */
  openTo?: OpenTo;

  // Demographics / Voluntary EEO (Optional)
  gender?: string;
  veteranStatus?: string;
  disabilityStatus?: string;

  // Skills & Summary
  headline: string;
  summary: string;
  skills: string[];

  // Deep AI Context for Autofill & Essay Generation
  keyAccomplishments: string[];

  // Work & Education
  experiences: WorkExperience[];
  education: Education[];

  // Resume details
  resumeFileName?: string;
  resumeText?: string;
  updatedAt: string;
}

export const DEFAULT_PROFILE: CandidateProfile = {
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  location: '',
  linkedinUrl: '',
  githubUrl: '',
  portfolioUrl: '',
  workAuthorization: '',
  requiresSponsorship: false,
  headline: '',
  summary: '',
  skills: [],
  keyAccomplishments: [],
  experiences: [],
  education: [],
  updatedAt: new Date().toISOString(),
};

/**
 * Whether the AI has something to score or write from: a filled-in experience, a summary, or skills with a headline.
 * The AI routes see the profile fields only (forPrompt drops resumeText), so an uploaded PDF alone does not count;
 * importing the resume fills these. Experience or summary is also what POST /v1/ai/tailor requires.
 */
export const profileReadyForAi = (p: CandidateProfile): boolean =>
  p.experiences.some((e) => Boolean(e.role?.trim() || e.company?.trim())) ||
  Boolean(p.summary?.trim()) ||
  (p.skills.length > 0 && Boolean(p.headline?.trim()));
