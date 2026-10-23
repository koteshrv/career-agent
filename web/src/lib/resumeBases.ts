import { saas, type StoredResume } from './saas/client';
import { importResumeText } from './saas/ai';
import { readResumeText } from './resumeText';
import { profileResume } from './tailoredResume';
import { DEFAULT_PROFILE, type CandidateProfile } from '../types/profile';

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
  const text = await readResumeText(file);
  if (text.length < 50) throw new Error('No text could be read from that file. If it is a PDF, export a text-based PDF rather than a scan.');
  return saas().uploadResume({ file, text: text.slice(0, 50_000), name });
}

/** Fills a stored base's structured content: from the profile (free), or by reading its own text with AI (1 credit). */
export async function structureBase(id: string, how: 'profile' | 'ai', profile: CandidateProfile) {
  if (how === 'profile') return saas().updateResume(id, { data: profileResume(profile) });
  const { resume } = await saas().getResume(id);
  if (!resume.text) throw new Error('This file has no readable text. Upload it again, or use your profile instead.');
  const { profile: read } = await importResumeText(resume.text.slice(0, 50_000));
  return saas().updateResume(id, { data: profileResume({ ...DEFAULT_PROFILE, ...read } as CandidateProfile) });
}
