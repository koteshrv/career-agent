import { postForm } from './client';

/** What POST /api/resumes/upload extracts with the instance's own AI (empty lists when it could not). */
export interface UploadedResume {
  resumes: string[];
  warning?: string | null;
  profile?: { target_roles?: string[]; keywords?: string[]; excludes?: string[]; locations?: string[] };
}

/** Self-hosted: the file goes to the local backend, which keeps it for generation and proposes search defaults. */
export async function uploadResumeToBackend(file: File): Promise<UploadedResume> {
  const form = new FormData();
  form.append('file', file);
  return postForm<UploadedResume>('/api/resumes/upload', form);
}
