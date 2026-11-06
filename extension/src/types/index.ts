export type WorkAuthorizationStatus =
  | 'INDIAN_CITIZEN'
  | 'NEED_VISA_ABROAD'
  | 'US_CITIZEN'
  | 'GREEN_CARD'
  | 'PERMANENT_RESIDENT'
  | 'NEED_SPONSORSHIP'
  | 'STUDENT_VISA'
  | 'OTHER';

/** Work authorization in one country (ISO code key in CandidateProfile.workAuthByCountry). */
export type CountryWorkAuth = 'citizen' | 'permanent_resident' | 'authorized' | 'needs_sponsorship';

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

/**
 * Candidate profile. Contact + work-auth fields are required (the popup form edits them);
 * the rich fields are optional and arrive from the careeragent.fyi dashboard over the bridge.
 */
export interface CandidateProfile {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  location: string;
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  /** Empty until the user picks one; work-auth and sponsorship questions are skipped while it is empty. */
  workAuthorization: WorkAuthorizationStatus | '';
  requiresSponsorship: boolean;
  /**
   * Work authorization per country, e.g. { IN: 'citizen', US: 'needs_sponsorship' }. When set, work-auth questions are
   * answered for the job's country only (from the question, the posting or the job record), and left empty otherwise.
   * The single workAuthorization above is the fallback for profiles that never set this.
   */
  workAuthByCountry?: Partial<Record<string, CountryWorkAuth>>;
  /** India-style application fields, kept as typed (numbers as strings). */
  currentCtcLpa?: string;
  expectedCtcLpa?: string;
  noticeDays?: string;
  totalYoe?: string;
  currentCompany?: string;
  /** Cities the candidate would work in, best first (the dashboard's preferred cities). */
  preferredLocations?: string[];
  gender?: string;
  veteranStatus?: string;
  disabilityStatus?: string;
  headline?: string;
  summary?: string;
  skills?: string[];
  keyAccomplishments?: string[];
  experiences?: WorkExperience[];
  education?: Education[];
  resumeFileName?: string;
  resumeText?: string;
  updatedAt?: string;
}

export type ATSType =
  | 'greenhouse'
  | 'lever'
  | 'ashby'
  | 'linkedin'
  | 'indeed'
  | 'generic';

export interface JobDetails {
  title: string;
  company: string;
  location: string;
  url: string;
  atsType: ATSType;
  salary?: string;
  description?: string;
  detectedAt?: string;
}

export type ApplicationStatus =
  | 'SAVED'
  | 'APPLIED'
  | 'INTERVIEWING'
  | 'OFFER'
  | 'ARCHIVED';

/** Same shape as the web dashboard's TrackedApplication so records pass through the bridge unchanged. */
export interface TrackedApplication {
  id: string;
  company: string;
  title: string;
  location?: string;
  url: string;
  salary?: string;
  status: ApplicationStatus;
  appliedDate: string; // ISO
  followUpDate?: string; // ISO
  followedUp?: boolean;
  notes?: string;
  contactName?: string;
  contactEmail?: string;
  atsProvider?: string;
  updatedAt: string; // ISO, last-write-wins clock for sync
}

export interface FillReport {
  /** Fields autofill set, with the label it read and the value it wrote. */
  filled: Array<{ label: string; value: string }>;
  /** Required fields that are still empty after the run. */
  empty: string[];
}

export interface AutofillResult {
  success: boolean;
  fieldsFilled: number;
  atsType: ATSType;
  message: string;
  details?: Record<string, string>;
  report?: FillReport;
  /** Canonical keys the AI mapping named on this form, by normalized label ("" = none fits), for the caller to cache. */
  learnedLabelKeys?: Record<string, string>;
  /** Required fields left empty, as a privacy-safe report (src/lib/autofill/fieldreport.ts). Sent only with the user's consent. */
  fieldReports?: import('../lib/autofill/fieldreport').FieldReport[];
}

/**
 * The CareerAgent account AI calls go through. Kept in its own storage key (never exported, never sent over the bridge).
 * hosted: a `cae_…` bearer token the signed-in dashboard mints (POST /v1/auth/extension-token, 7 days) and hands over
 * the bridge (set_hosted_token). none: signed out.
 */
export interface Connection {
  mode: 'none' | 'hosted';
  token?: string;
  /** hosted: when the token stops working (ISO). */
  expiresAt?: string;
  /** hosted: the signed-in account. */
  email?: string;
  /** The API answered 404 for an AI route (when, ms): AI buttons are hidden for ten minutes, then it is tried again. */
  aiMissing?: boolean;
  aiMissingAt?: number;
  /** The user signed out in the extension: the dashboard does not reconnect it on its own. */
  manual?: boolean;
}

/** Bring your own key: stored in its own storage key, never in settings, exports or the bridge. */
export type Provider = 'gemini' | 'openai' | 'anthropic' | 'xai';

export interface Byok {
  /** Which provider the key is for; Gemini by default. */
  provider: Provider;
  /** The API key the user pasted (named geminiKey from when Gemini was the only provider; stored data keeps that name); empty means AI goes through the CareerAgent account. */
  geminiKey: string;
  /** Model id; empty means the provider's default. */
  model: string;
}

export interface ExtensionSettings {
  /** Share anonymous usage stats (see README "Data sent"). On by default, with a switch. */
  shareAnonymousStats: boolean;
  /** False/absent = the on-by-default notice has not been acknowledged yet (older installs); getSettings then reports stats as on. */
  statsNoticeSeen?: boolean;
  autoTrackOnAutofill: boolean;
  /** Add the job to the pipeline as Applied when an application form is submitted on a known ATS. */
  autoTrackOnSubmit: boolean;
  notificationsEnabled: boolean;
  followUpDays: number;
  /**
   * "Help improve autofill": send which required questions could not be filled (label, control attributes, site address
   * without personal parts; never values). On unless false (undefined = on).
   */
  shareFieldReports?: boolean;
}

/** An answer the user approved once; offered again when the same question appears. */
export interface SavedAnswer {
  question: string;
  answer: string;
  updatedAt: string;
  /** The canonical key it answers ("source_how_heard", "eeo:gender"); absent for answers kept by exact question. */
  key?: string;
}

/** The resume file the extension attaches to file inputs during autofill. */
export type ResumeKind = 'pdf' | 'tex' | 'md' | 'txt';

export interface StoredResume {
  id?: string;
  name: string;
  type: string;
  size: number;
  data: string; // base64 for PDFs, empty for text formats
  text?: string; // the source for tex/md/txt resumes
  kind?: ResumeKind;
  /** The PDF autofill attaches when a form asks for a resume. At most one. */
  forUploads?: boolean;
  updatedAt: string;
}

export interface ResumeMeta {
  id: string;
  name: string;
  kind: ResumeKind;
  size: number;
  updatedAt: string;
  forUploads: boolean;
}

export interface CompanySignal {
  company_slug: string;
  total_applications: number;
  interview_rate: number;
  ghost_score: number;
  median_response_days: number | null;
}

export interface ResumeFilters {
  roles: string;
  keywords: string;
  excludes: string;
  location: string;
}

export type ExtensionView = 'job' | 'pipeline' | 'settings';
