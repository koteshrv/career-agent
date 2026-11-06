export const DEFAULT_DESCRIPTION = 'One application for everything: find jobs straight from company career sites, tailor your resume, apply, autofill forms and track every application. ' + 'Free to start; Pro adds AI match scores, tailored resumes and drafts.';
/** Title and description per route: SEOUpdater sets them in the SPA, src/ssr/legal.tsx in the static legal pages. */
export const routeConfig: Record<string, { title: string; description?: string }> = {
  '/': { title: 'CareerAgent: one application for everything in your job search', description: DEFAULT_DESCRIPTION },
  '/jobs': { title: 'Jobs | CareerAgent', description: 'Search open roles straight from employers’ own career sites. Free, no account needed.' },
  '/matches': { title: 'Matched Jobs | CareerAgent' },
  '/companies': { title: 'Companies | CareerAgent', description: 'Every employer CareerAgent indexes, with live open-role counts.' },
  '/analytics': { title: 'Job market explorer | CareerAgent', description: 'Open roles by city, skill, category, seniority and work mode, with live counts you can filter.' },
  '/status': { title: 'Status | CareerAgent', description: 'Live status of CareerAgent: website, API, job feed freshness, search, AI features and sign-in, with 24-hour uptime and incident notes.' },
  '/about': { title: 'About | CareerAgent', description: 'Who builds CareerAgent, how the job index is made, and how your data is handled.' },
  '/pricing': { title: 'Pricing | CareerAgent', description: 'Free to browse. One Pro pass for 30 days adds AI match scores, tailored resumes and drafts. One-time payment, no auto-renew.' },
  '/privacy': { title: 'Privacy | CareerAgent', description: 'What the hosted CareerAgent stores, who processes it and where, how long it is kept, and your rights under India’s DPDP Act.' },
  '/terms': { title: 'Terms of service | CareerAgent', description: 'The agreement between you and CareerAgent, in plain words.' },
  '/refund': { title: 'Cancellation and refunds | CareerAgent', description: 'Cancel Pro any time. Payments are non-refundable, except when you are charged in error.' },
  '/shipping': { title: 'Shipping and delivery | CareerAgent', description: 'CareerAgent Pro is delivered digitally to your account. Nothing physical is shipped.' },
  '/contact': { title: 'Contact | CareerAgent', description: 'Support, bug reports, privacy requests and the grievance officer.' },
  '/extension': { title: 'Install the extension | CareerAgent', description: 'Install the CareerAgent browser extension from the Chrome Web Store.' },
  '/report': { title: 'Report a problem | CareerAgent' },
  '/signin': { title: 'Sign in | CareerAgent' },
  '/drafts': { title: 'Drafts | CareerAgent' },
  '/pipeline': { title: 'Pipeline | CareerAgent' },
  '/profile': { title: 'Profile | CareerAgent' },
  '/settings': { title: 'Settings | CareerAgent' },
};
