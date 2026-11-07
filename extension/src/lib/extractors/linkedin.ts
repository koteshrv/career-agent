import { JobDetails } from '../../types';
import { readBoardJob } from '../jobboards';

export function isLinkedInJobsPage(url: string): boolean {
  return url.includes('linkedin.com/jobs');
}

export function extractLinkedIn(url: string, doc: Document = document): JobDetails | null {
  if (!isLinkedInJobsPage(url)) return null;

  // The board reader works from the tab title and the description block, which survive LinkedIn's renamed classes;
  // it also gives the same canonical URL whether the job is open in a list (?currentJobId=) or on its own page.
  const board = readBoardJob(url, doc);
  if (board?.title && board.company) {
    const loc = doc.querySelector('.job-details-jobs-unified-top-card__bullet, .jobs-unified-top-card__bullet, .topcard__flavor--bullet');
    return { title: board.title, company: board.company, location: loc?.textContent?.trim() ?? '', url: board.url, atsType: 'linkedin', description: board.description };
  }

  // Title extraction
  const titleEl =
    doc.querySelector('.job-details-jobs-unified-top-card__job-title') ||
    doc.querySelector('.jobs-unified-top-card__job-title') ||
    doc.querySelector('.top-card-layout__title') ||
    doc.querySelector('h1.t-24') ||
    doc.querySelector('h1');
  if (!titleEl) return null; // the page has not drawn the posting yet: no placeholder job
  const title = titleEl.textContent?.trim() || 'LinkedIn Job';

  // Company extraction
  const companyEl =
    doc.querySelector('.job-details-jobs-unified-top-card__company-name a') ||
    doc.querySelector('.job-details-jobs-unified-top-card__company-name') ||
    doc.querySelector('.jobs-unified-top-card__company-name') ||
    doc.querySelector('.topcard__org-name-link') ||
    doc.querySelector('a.topcard__org-name-link');
  const company = companyEl?.textContent?.trim() || 'LinkedIn Recruiter';

  // Location extraction
  const locationEl =
    doc.querySelector('.job-details-jobs-unified-top-card__bullet') ||
    doc.querySelector('.jobs-unified-top-card__bullet') ||
    doc.querySelector('.topcard__flavor--bullet') ||
    doc.querySelector('.job-details-jobs-unified-top-card__workplace-type');
  const location = locationEl?.textContent?.trim() || 'Location via LinkedIn';

  return {
    title,
    company,
    location,
    url: (doc.querySelector('link[rel="canonical"]') as HTMLLinkElement)?.href || url,
    atsType: 'linkedin',
  };
}
