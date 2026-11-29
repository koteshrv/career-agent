import { saas, type StoredResume } from './saas/client';
import { importResumeText, structureResumeOnServer } from './saas/ai';
import { ApiError } from './saas/client';
import { readResumeText } from './resumeText';
import { profileResume } from './tailoredResume';
import { DEFAULT_PROFILE, type CandidateProfile } from '../types/profile';
import { getStoredProfile, saveStoredProfile } from './profileStorage';
import { pushServerProfile } from './serverProfile';

/**
 * Base resumes kept in the account (GET /v1/resumes): what tailoring starts from and never changes. Each is a PDF, a
 * Word file, plain text or the user's own LaTeX; all but LaTeX need their structured content (`has_data`) before
 * tailoring, filled once from the profile or by reading the file with AI.
 */
export const BASE_ACCEPT = '.pdf,.docx,.txt,.md,.tex,application/pdf';
const MAX_BYTES = 2 * 1024 * 1024;

export const isTexBase = (r: Pick<StoredResume, 'content_type'>) => r.content_type === 'application/x-tex';
/** Whether tailoring can start from it now; an older API (no content types) cannot tailor from stored resumes at all. */
export const baseReady = (r: StoredResume) => isTexBase(r) || r.has_data === true;
export const supportsBases = (r: StoredResume) => r.content_type !== undefined;

const TYPE_LABEL: Record<string, string> = {
  'application/pdf': 'PDF', 'application/x-tex': 'LaTeX', 'text/plain': 'Text', 'text/markdown': 'Markdown',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
};
export const typeLabel = (r: StoredResume) => TYPE_LABEL[r.content_type ?? 'application/pdf'] ?? 'File';
export const baseName = (r: StoredResume) => r.name || r.filename.replace(/\.[a-z0-9]+$/i, '');

/** Checks, reads the text in this browser, and stores the file as a new base resume. */
export async function uploadBase(file: File, name?: string) {
  if (!/\.(pdf|docx|txt|md|tex)$/i.test(file.name)) throw new Error('Choose a PDF, a Word file (.docx), plain text (.txt, .md) or LaTeX (.tex).');
  if (file.size > MAX_BYTES) throw new Error('Keep the file under 2 MB.');
  const text = await readResumeText(file).catch(() => '');
  // A PDF this browser could not read is still stored: the server tries its own reader, and says so plainly if it is a scan.
  const res = await saas().uploadResume({ file, text: text.slice(0, 50_000), name });
  if (text.trim()) {
    const p = getStoredProfile();
    if (!p.resumeText) {
      saveStoredProfile({ ...p, resumeText: text });
      void pushServerProfile({ resume_text: text.trim().slice(0, 6000) }).catch(() => {});
    }
  }
  return res;
}

/**
 * uploadBase, then fills the new base's structured content from the profile (free) when the profile has work history,
 * so Drafts can tailor from it straight away. A .tex needs no data; a failed fill leaves the stored file in place.
 */
export async function storeBase(file: File, profile: CandidateProfile, name?: string) {
  const res = await uploadBase(file, name);
  if (!isTexBase(res.resume) && profile.experiences.length > 0) {
    await structureBase(res.resume.id, 'profile', profile).catch(() => {});
  }
  return res;
}

/** Fills a stored base's structured content: from the profile (free), or by reading its own text with AI (0.5 credit). */
export async function structureBase(id: string, how: 'profile' | 'ai', profile: CandidateProfile) {
  if (how === 'profile') return saas().updateResume(id, { data: profileResume(profile) });
  try {
    return await structureResumeOnServer(id);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404 && !e.code)) throw e; // an API without the route: read it here
  }
  const { resume } = await saas().getResume(id);
  if (!resume.text) throw new Error('This file has no readable text. Upload it again, or use your profile instead.');
  const { profile: read } = await importResumeText(resume.text.slice(0, 50_000));
  return saas().updateResume(id, { data: profileResume({ ...DEFAULT_PROFILE, ...read } as CandidateProfile) });
}
