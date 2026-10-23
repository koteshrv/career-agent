/** Skill x city landing pages (/jobs/react/bengaluru). One list drives the route, the static HTML and the sitemap (scripts/build-content.mjs). */
export interface Slugged { slug: string; name: string; /** Value for the search's `q` / `cities` param when it differs from the display name. */ q?: string }

export const SKILL_PAGES: Slugged[] = [
  { slug: 'react', name: 'React' }, { slug: 'java', name: 'Java' }, { slug: 'python', name: 'Python' }, { slug: 'javascript', name: 'JavaScript' },
  { slug: 'typescript', name: 'TypeScript' }, { slug: 'node-js', name: 'Node.js', q: 'node.js' }, { slug: 'angular', name: 'Angular' },
  { slug: 'golang', name: 'Golang' }, { slug: 'dotnet', name: '.NET', q: '.net' }, { slug: 'c-plus-plus', name: 'C++', q: 'c++' },
  { slug: 'php', name: 'PHP' }, { slug: 'android', name: 'Android' }, { slug: 'ios', name: 'iOS' }, { slug: 'flutter', name: 'Flutter' },
  { slug: 'devops', name: 'DevOps' }, { slug: 'aws', name: 'AWS' }, { slug: 'azure', name: 'Azure' }, { slug: 'kubernetes', name: 'Kubernetes' },
  { slug: 'sql', name: 'SQL' }, { slug: 'data-engineer', name: 'Data engineer', q: 'data engineer' }, { slug: 'data-scientist', name: 'Data scientist', q: 'data scientist' },
  { slug: 'machine-learning', name: 'Machine learning', q: 'machine learning' }, { slug: 'qa', name: 'QA' }, { slug: 'salesforce', name: 'Salesforce' },
  { slug: 'sap', name: 'SAP' }, { slug: 'product-manager', name: 'Product manager', q: 'product manager' }, { slug: 'ui-ux', name: 'UI/UX', q: 'ux' },
  { slug: 'cyber-security', name: 'Cyber security', q: 'security' }, { slug: 'business-analyst', name: 'Business analyst', q: 'business analyst' }, { slug: 'fresher', name: 'Fresher', q: 'fresher' },
];
export const CITY_PAGES: Slugged[] = [
  { slug: 'bengaluru', name: 'Bengaluru' }, { slug: 'hyderabad', name: 'Hyderabad' }, { slug: 'pune', name: 'Pune' }, { slug: 'mumbai', name: 'Mumbai' },
  { slug: 'chennai', name: 'Chennai' }, { slug: 'delhi', name: 'Delhi' }, { slug: 'gurugram', name: 'Gurugram' }, { slug: 'noida', name: 'Noida' },
  { slug: 'kolkata', name: 'Kolkata' }, { slug: 'ahmedabad', name: 'Ahmedabad' }, { slug: 'kochi', name: 'Kochi' }, { slug: 'coimbatore', name: 'Coimbatore' },
  { slug: 'jaipur', name: 'Jaipur' }, { slug: 'indore', name: 'Indore' }, { slug: 'chandigarh', name: 'Chandigarh' },
];

export interface Landing { skill: Slugged; city: Slugged; title: string; description: string; h1: string; intro: string; searchHref: string }

export function landing(skillSlug: string, citySlug: string): Landing | null {
  const skill = SKILL_PAGES.find((s) => s.slug === skillSlug);
  const city = CITY_PAGES.find((c) => c.slug === citySlug);
  if (!skill || !city) return null;
  const h1 = `${skill.name} jobs in ${city.name}`;
  return {
    skill, city, h1,
    title: `${h1} | CareerAgent`,
    description: `Open ${skill.name} jobs in ${city.name}, taken from employers' own career sites. Filter by experience, salary in LPA and notice period. Free during the beta.`,
    intro: `Open ${skill.name} roles in ${city.name}, collected from company career pages and hiring systems rather than reposted ads. Each posting shows how recently it was checked, so you can skip the ones that have closed. Narrow the list by years of experience, salary in LPA, notice period or company type.`,
    searchHref: `/jobs?${new URLSearchParams({ q: skill.q ?? skill.name, cities: city.name })}`,
  };
}
