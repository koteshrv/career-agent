import { LEGAL } from './legal';

/** A support email with its subject filled in. */
const mail = (subject: string) => `mailto:${LEGAL.supportEmail}?subject=${encodeURIComponent(subject)}`;

/**
 * Every external URL the site prints, once. The community link renders only in SiteFooter; pages import the
 * contextual ones (problem reports, the extension download).
 */
export const LINKS = {
  // VITE_EXTENSION_STORE_URL: the Chrome Web Store listing, once published.
  extensionDownload: import.meta.env.VITE_EXTENSION_STORE_URL || 'https://github.com/koteshrv/career-agent-extension/releases/latest',
  reportIssue: mail('Problem report'),
  addEmployer: mail('Add employer: '),
  discord: import.meta.env.VITE_DISCORD_URL || 'https://discord.gg/ckafJ5wTKK',
} as const;
