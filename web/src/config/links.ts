import { LEGAL } from './legal';

/** A self-hosted copy has no support inbox: problems and employer requests go to the project's issue tracker. */
const ISSUES = 'https://github.com/koteshrv/career-agent/issues/new'

/** A support email with its subject filled in. */
const mail = (subject: string) => `mailto:${LEGAL.supportEmail}?subject=${encodeURIComponent(subject)}`;

/**
 * Every external URL the site prints, once. Pages import the contextual ones
 * (problem reports). The extension's install link is EXTENSION_STORE_URL in lib/extensionBridge.
 */
export const LINKS = {
  reportIssue: import.meta.env.VITE_APP_MODE === 'selfhosted' ? ISSUES : mail('Problem report'),
  addEmployer: import.meta.env.VITE_APP_MODE === 'selfhosted' ? ISSUES : mail('Add employer: '),
} as const;
