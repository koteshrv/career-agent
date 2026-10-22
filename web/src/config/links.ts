import { LEGAL } from './legal';

/** A support email with its subject filled in. */
const mail = (subject: string) => `mailto:${LEGAL.supportEmail}?subject=${encodeURIComponent(subject)}`;

/**
 * Every external URL the site prints, once. Pages import the contextual ones
 * (problem reports). The extension's install link is LINKS.extensionStore (useExtensionInstallUrl lets GET /v1/config override it).
 */
export const LINKS = {
  extensionStore: 'https://chromewebstore.google.com/detail/flinemhgajjplodcfjnplecffnilcnoi',
  reportIssue: mail('Problem report'),
  addEmployer: mail('Add employer: '),
} as const;
