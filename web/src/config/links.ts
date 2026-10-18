import { LEGAL } from './legal';

/** A support email with its subject filled in. */
const mail = (subject: string) => `mailto:${LEGAL.supportEmail}?subject=${encodeURIComponent(subject)}`;

/**
 * Every external URL the site prints, once. The community link renders only in SiteFooter; pages import the
 * contextual ones (problem reports). The extension's install link comes from GET /v1/config (useExtensionInstallUrl).
 */
export const LINKS = {
  reportIssue: mail('Problem report'),
  addEmployer: mail('Add employer: '),
  discord: import.meta.env.VITE_DISCORD_URL || 'https://discord.gg/ckafJ5wTKK',
} as const;
