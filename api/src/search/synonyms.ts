/**
 * Search synonyms: groups of terms that mean the same thing in a job posting. A typed term is OR-expanded into its
 * group (the other members score a little lower, see rank.ts). All lower-case, equivalence only: "java" is never in the
 * same group as "javascript", and nothing here widens a role ("developer" is not "engineer").
 *
 * Seed: hand-curated, checked against jobs.skills co-occurrence in a production sample (apim / azure api management /
 * azure apim, github actions, k8s, js, ml all appear in the skills of real postings). To extend: add a line.
 * Multi-word members double as known phrases, so "github actions" stays one search unit instead of two words.
 */
const GROUPS: string[][] = [
  ['apim', 'azure api management'], // "azure apim" is not a member: typed, it is two words (azure + apim), so the thin case gets partial matches
  ['k8s', 'kubernetes'],
  ['js', 'javascript'],
  ['ts', 'typescript'],
  ['ml', 'machine learning'],
  ['ai', 'artificial intelligence'],
  ['nlp', 'natural language processing'],
  ['dl', 'deep learning'],
  ['llm', 'large language model'],
  ['cv', 'computer vision'],
  ['nodejs', 'node.js', 'node js'],
  ['reactjs', 'react.js', 'react js'],
  ['vuejs', 'vue.js', 'vue js'],
  ['nextjs', 'next.js', 'next js'],
  ['golang', 'go lang'],
  ['postgres', 'postgresql'],
  ['mongo', 'mongodb'],
  ['mssql', 'sql server'],
  ['gcp', 'google cloud platform', 'google cloud'],
  ['aws', 'amazon web services'],
  ['cicd', 'ci cd'],
  ['gh actions', 'github actions'],
  ['tf', 'terraform'],
  ['iac', 'infrastructure as code'],
  ['sre', 'site reliability engineer'],
  ['qa', 'quality assurance'],
  ['sdet', 'software development engineer in test'],
  ['sde', 'software development engineer', 'software engineer'],
  ['swe', 'software engineer'],
  ['fullstack', 'full stack', 'full-stack'],
  ['frontend', 'front end', 'front-end'],
  ['backend', 'back end', 'back-end'],
  ['devops', 'dev ops'],
  ['ux', 'user experience'],
  ['ui', 'user interface'],
  ['hr', 'human resources'],
  ['bi', 'business intelligence'],
  ['pm', 'product manager'],
  ['dba', 'database administrator'],
  ['rpa', 'robotic process automation'],
  ['seo', 'search engine optimization'],
  ['sap', 'sap erp'],
  ['powerbi', 'power bi'],
  ['springboot', 'spring boot'],
  ['dotnet', '.net', 'dot net'],
  ['c sharp', 'c#', 'csharp'],
  ['sfdc', 'salesforce'],
  ['etl', 'extract transform load'],
  ['gen ai', 'generative ai', 'genai'],
];

/** term -> the other members of its group. */
const BY_TERM = new Map<string, string[]>();
for (const g of GROUPS) for (const t of g) BY_TERM.set(t, g.filter((x) => x !== t));

/** The synonyms of a (lower-cased, trimmed) term; empty when it has none. */
export const synonymsOf = (term: string): string[] => BY_TERM.get(term) ?? [];

/** Every multi-word term worth keeping together when free text is cut into units, longest first. */
export const KNOWN_PHRASES: string[] = [...BY_TERM.keys()].filter((t) => /\s/.test(t))
  .sort((a, b) => b.length - a.length);
