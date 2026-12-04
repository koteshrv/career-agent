const PENDING = 'careeragent_apply_pending'; // sessionStorage: the job whose "Apply on X's site" was just tapped
const ASKED = 'careeragent_applied_asked'; // localStorage: jobs already asked about, so it never asks twice

const askedIds = (): string[] => {
  try { return JSON.parse(localStorage.getItem(ASKED) || '[]'); } catch { return []; }
};

/** Call when the user leaves for the employer's site. */
export function recordApplyTap(jobId: string) {
  try { sessionStorage.setItem(PENDING, jobId); } catch { /* storage blocked: no prompt, nothing lost */ }
}

/** True at most once per job: back from this job's apply link, signed in, and not marked applied yet. */
export function checkShouldAskApplied(jobId: string, opts: { signedIn: boolean; alreadyApplied: boolean }): boolean {
  try {
    if (sessionStorage.getItem(PENDING) !== jobId) return false;
    if (!opts.signedIn) return false;
    sessionStorage.removeItem(PENDING);
    const asked = askedIds();
    if (asked.includes(jobId) || opts.alreadyApplied) return false;
    localStorage.setItem(ASKED, JSON.stringify([...asked, jobId].slice(-500)));
    return true;
  } catch {
    return false;
  }
}
