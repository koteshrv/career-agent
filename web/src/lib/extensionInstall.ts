/** The extension is a Chrome Web Store build: only desktop Chromium browsers can install it. */
export function canInstallExtension(userAgent: string): boolean {
  return /Chrome\/\d/.test(userAgent) && !/Android|Mobi|iPhone|iPad|iPod|Tablet|Firefox|SamsungBrowser/i.test(userAgent);
}

export const INSTALL_DISMISSED_KEY = 'careeragent_ext_pill_dismissed';

export const APPLY_NUDGE_SNOOZE_KEY = 'careeragent_apply_ext_snoozed_until';
export const APPLY_NUDGE_SNOOZE_DAYS = 14;
export const APPLY_NUDGE_SNOOZE_MS = APPLY_NUDGE_SNOOZE_DAYS * 24 * 60 * 60 * 1000;

export function isApplyExtensionNudgeSnoozed(now = Date.now()): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem(APPLY_NUDGE_SNOOZE_KEY);
    if (!raw) return false;
    const until = Number(raw);
    return Number.isFinite(until) && until > now;
  } catch {
    return false;
  }
}

export function snoozeApplyExtensionNudge(now = Date.now()): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(APPLY_NUDGE_SNOOZE_KEY, String(now + APPLY_NUDGE_SNOOZE_MS));
  } catch {
    /* storage blocked: hidden for this visit only */
  }
}

export function shouldShowApplyExtensionNudge(opts: {
  clicked: boolean;
  signedIn: boolean;
  extensionInstalled: boolean | null;
  userAgent: string;
  snoozed: boolean;
}): boolean {
  return (
    opts.clicked &&
    opts.signedIn &&
    opts.extensionInstalled === false &&
    canInstallExtension(opts.userAgent) &&
    !opts.snoozed
  );
}

