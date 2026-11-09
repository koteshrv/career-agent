/** Pure helpers for resume hint visibility. No external imports, so scripts/resumeHint.test.ts runs in node. */

export interface ResumeHintState {
  isExtensionConnected: boolean;
  hasResume: boolean;
}

export interface CheckHasResumeInput {
  resumeFileName?: string | null;
  resumeText?: string | null;
  hasStoredResumes?: boolean;
  profileReady?: boolean;
}

/**
 * Checks whether a resume or filled profile already exists in the account or local storage.
 */
export function checkHasResume(input?: CheckHasResumeInput | null): boolean {
  if (!input) return false;
  if (typeof input.resumeFileName === 'string' && input.resumeFileName.trim().length > 0) return true;
  if (typeof input.resumeText === 'string' && input.resumeText.trim().length > 0) return true;
  if (input.hasStoredResumes === true) return true;
  if (input.profileReady === true) return true;
  return false;
}

/**
 * Show a gentle resume hint when extension is not connected AND no resume exists.
 * Hide it whenever the extension is connected OR a resume exists.
 */
export function shouldShowResumeHint(state: ResumeHintState): boolean {
  return !state.isExtensionConnected && !state.hasResume;
}
