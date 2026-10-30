import { BETA_FREE } from './beta';
export const DEFAULT_DESCRIPTION = 'Jobs straight from company career sites, including Indian hiring systems, scored against your resume. ' + (BETA_FREE ? 'Free during the beta.' : 'Free to browse; Pro adds AI match scores and drafts.');
/** Title and description per route: SEOUpdater sets them in the SPA, src/ssr/legal.tsx in the static legal pages. */
export const routeConfig: Record<string, { title: string; description?: string }> = {
  '/': { title: 'CareerAgent: jobs straight from company career sites, scored against your resume', description: DEFAULT_DESCRIPTION },
  '/jobs': { title: 'Jobs | CareerAgent', description: 'Search open roles straight from employers’ own career sites. Free, no account needed.' },
  '/matches': { title: 'Matched Jobs | CareerAgent' },
  '/portals': { title: 'Company Portals | CareerAgent', description: 'Every employer CareerAgent indexes, with live open-role counts.' },
  '/analytics': { title: 'Job market explorer | CareerAgent', description: 'Open roles by city, skill, category, seniority and work mode, with live counts you can filter.' },
  '/open': { title: 'Open data | CareerAgent', description: 'How many jobs, companies and sources CareerAgent indexes, top cities and skills, and jobs added per day.' },
  '/status': { title: 'Status | CareerAgent', description: 'Whether the CareerAgent API and database are up, and when jobs were last pulled.' },
  '/about': { title: 'About | CareerAgent', description: 'Who builds CareerAgent, how the job index is made, and how your data is handled.' },
  '/pricing': { title: 'Pricing | CareerAgent', description: BETA_FREE ? 'Free during the beta; paid plans will come later.' : 'Free to browse. Basic adds AI match scores and drafts for ₹149 a month; Pro adds more AI and match alerts for ₹299. Cancel any time.' },
  '/privacy': { title: 'Privacy | CareerAgent', description: 'What the hosted CareerAgent stores, who processes it and where, how long it is kept, and your rights under India’s DPDP Act.' },
  '/terms': { title: 'Terms of service | CareerAgent', description: 'The agreement between you and CareerAgent, in plain words.' },
  '/refund': { title: 'Cancellation and refunds | CareerAgent', description: 'Cancel Basic or Pro any time. Payments are non-refundable, except when you are charged in error.' },
  '/shipping': { title: 'Shipping and delivery | CareerAgent', description: 'CareerAgent Pro is delivered digitally to your account. Nothing physical is shipped.' },
  '/contact': { title: 'Contact | CareerAgent', description: 'Support, bug reports, privacy requests and the grievance officer.' },
  '/extension': { title: 'Install the extension | CareerAgent', description: 'Install the CareerAgent browser extension from the Chrome Web Store.' },
  '/chatgpt': { title: 'Search jobs from ChatGPT | CareerAgent', description: 'Ask ChatGPT for jobs in plain words and it searches CareerAgent’s index, with a focus on India. No account needed, read-only.' },
  '/mcp': { title: 'CareerAgent MCP server for Claude, Cursor and more | CareerAgent', description: 'Connect Claude, Cursor or any MCP client to CareerAgent’s job search. Copy-paste setup, the tools, privacy and limits.' },
  '/report': { title: 'Report a problem | CareerAgent' },
  '/signin': { title: 'Sign in | CareerAgent' },
  '/drafts': { title: 'Drafts | CareerAgent' },
  '/pipeline': { title: 'Pipeline | CareerAgent' },
  '/profile': { title: 'Profile | CareerAgent' },
  '/settings': { title: 'Settings | CareerAgent' },
};
