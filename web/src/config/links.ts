/**
 * Every external URL the site prints, once. Social and community links render only in SiteFooter
 * (and the creator line on About); pages import the contextual ones (issues, extension download).
 */
const GH = 'https://github.com/koteshrv';

export const LINKS = {
  webRepo: `${GH}/career-agent-web`,
  selfHostRepo: `${GH}/career-agent`,
  extensionRepo: `${GH}/career-agent-extension`,
  extensionDownload: `${GH}/career-agent-extension/releases/latest`,
  issues: `${GH}/career-agent-web/issues`,
  newIssue: `${GH}/career-agent-web/issues/new`,
  addEmployerIssue: `${GH}/career-agent-web/issues/new?title=Add%20employer%3A%20`,
  discord: import.meta.env.VITE_DISCORD_URL || 'https://discord.gg/ckafJ5wTKK',
  creatorLinkedIn: 'https://www.linkedin.com/in/koteshrv',
  creatorGitHub: GH,
} as const;
