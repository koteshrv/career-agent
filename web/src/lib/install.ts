import { useSyncExternalStore } from 'react';

/**
 * "Add to home screen". Android Chrome fires beforeinstallprompt once the site is installable; we keep the event so a
 * button can call prompt() later. It is not preventDefault()ed, so Chrome's own install banner still shows as well.
 * iOS Safari has no such event: there the user installs from Share › Add to Home Screen, which is also the only way
 * web push works on iPhone (iOS 16.4+, from the Home Screen app).
 */
interface InstallPromptEvent extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const set = (e: InstallPromptEvent | null) => { deferred = e; listeners.forEach((l) => l()); };

// Registered on import (main.tsx imports this module first), since the event can fire before any page mounts.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => set(e as InstallPromptEvent));
  window.addEventListener('appinstalled', () => set(null));
}

/** The pending install prompt, or null when the browser has not offered one (installed, iOS, desktop Firefox...). */
export const useInstallPrompt = () =>
  useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => deferred, () => null);

/** Shows the browser's install dialog; the event is single-use either way. */
export async function promptInstall(): Promise<boolean> {
  const e = deferred;
  if (!e) return false;
  set(null);
  await e.prompt();
  return (await e.userChoice).outcome === 'accepted';
}

const standalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
/** iPhone or iPad (iPadOS reports a Mac with touch) in a browser tab, not the Home Screen app. */
export const iosNotInstalled = () =>
  typeof navigator !== 'undefined' && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) && !standalone();

const DISMISSED = 'careeragent_install_hint_dismissed';
export const installHintDismissed = () => { try { return localStorage.getItem(DISMISSED) === '1'; } catch { return false; } };
export const dismissInstallHint = () => { try { localStorage.setItem(DISMISSED, '1'); } catch { /* storage blocked: it shows again next visit */ } };
