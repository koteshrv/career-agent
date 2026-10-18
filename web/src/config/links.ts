import { LEGAL } from './legal';

/** A support email with its subject filled in. */
const mail = (subject: string) => `mailto:${LEGAL.supportEmail}?subject=${encodeURIComponent(subject)}`;

/**
 * Every external URL the site prints, once. Pages import the contextual ones
 * (problem reports). The extension's install link comes from GET /v1/config (useExtensionInstallUrl).
 */
export const LINKS = {
  reportIssue: mail('Problem report'),
  addEmployer: mail('Add employer: '),
} as const;
