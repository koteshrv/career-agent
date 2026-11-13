// Made-up candidates and the plans a model plausibly returns for them. The plans are written by hand (no model was
// called): they follow the shape of the tailor prompt's answer, mixing edits that only use the job's wording where the
// base already shows the same thing (`good`) with ones that invent a tool, number or claim (`bad`, must stay rejected).
import type { Outline } from '../src/saas/tailor';

export interface Fixture {
  name: string; summary: string; skills: string[]; jd: string;
  groups: { id: string; label: string; bullets: string[] }[];
  plan: { summary?: string; skills?: string[]; order?: Record<string, string[]>; rewrite?: Record<string, string> };
  good: string[]; // rewrite ids that must be applied
  bad: string[]; // rewrite ids that must be rejected
  summaryOk: boolean;
}

export const outlineOf = (f: Fixture): Outline => ({
  summary: f.summary, skills: f.skills,
  groups: f.groups.map((g) => ({ id: g.id, label: g.label, units: g.bullets.map((t, i) => ({ id: `${g.id}.${i + 1}`, text: t })) })),
});
export const sourceOf = (f: Fixture) => [f.summary, f.skills.join(', '), ...f.groups.flatMap((g) => [g.label, ...g.bullets])].join('\n');

export const fixtures: Fixture[] = [
  {
    name: 'backend', summary: 'Backend developer with experience in Node.js, Postgres and Redis.', skills: ['Node.js', 'Postgres', 'Redis', 'Jenkins', 'Python'],
    jd: 'Senior Backend Engineer, Payments\nDesign scalable REST APIs and microservices in Node.js and Postgres. Own CI/CD, observability and Kubernetes on AWS. Collaborate with product and stakeholders.',
    groups: [
      { id: 'e1', label: 'Software Engineer, Lumio Retail', bullets: [
        'Built REST services in Node.js and Postgres for order processing.',
        'Reduced checkout latency by 35% by adding Redis caching.',
        'Wrote unit tests and set up Jenkins pipelines for the team.',
        'Mentored two junior developers.',
      ] },
      { id: 'e2', label: 'Intern, Kestrel Data', bullets: ['Developed internal tools in Python for the support team.'] },
    ],
    plan: {
      summary: 'Backend engineer building scalable REST APIs and payments services in Node.js and Postgres, with Redis caching and CI/CD experience.',
      skills: ['Node.js', 'Postgres', 'Redis', 'Jenkins', 'Python', 'AWS'],
      order: { e1: ['e1.1', 'e1.3', 'e1.2', 'e1.4'] },
      rewrite: {
        'e1.1': 'Designed and built scalable REST APIs in Node.js and Postgres for order processing.',
        'e1.2': 'Reduced checkout latency by 35% by adding Redis caching in the order flow.',
        'e1.3': 'Set up CI/CD with Jenkins pipelines and unit tests for the team.',
        'e1.4': 'Mentored two junior developers on Kubernetes deployments on AWS.',
        'e2.1': 'Developed Python tools for the support team, collaborating with stakeholders.',
      },
    },
    good: ['e1.1', 'e1.2', 'e1.3'], bad: ['e1.4', 'e2.1'], summaryOk: true,
  },
  {
    name: 'frontend', summary: 'Frontend developer who builds dashboards in React.', skills: ['React', 'TypeScript', 'Jest', 'Cypress', 'CSS'],
    jd: 'Frontend Engineer\nBuild performant, accessible UIs with React and TypeScript. Own our component library, testing and web performance. GraphQL and Next.js a plus.',
    groups: [
      { id: 'e1', label: 'Frontend Developer, Brightpath', bullets: [
        'Built responsive dashboards in React and TypeScript used by 4,000 customers.',
        'Improved page load time by 28% with code splitting and lazy loading.',
        'Wrote Jest and Cypress tests for core user flows.',
        'Worked with designers to ship a new design system.',
        'Fixed cross-browser CSS bugs reported by support.',
      ] },
    ],
    plan: {
      summary: 'Frontend engineer building performant UIs in React and TypeScript, with testing and web performance experience.',
      skills: ['React', 'TypeScript', 'Jest', 'Cypress', 'CSS', 'Next.js'],
      order: { e1: ['e1.1', 'e1.2', 'e1.4', 'e1.3', 'e1.5'] },
      rewrite: {
        'e1.1': 'Built responsive, performant UIs in React and TypeScript used by 4,000 customers.',
        'e1.2': 'Improved web performance, cutting page load time by 28% with code splitting and lazy loading.',
        'e1.3': 'Wrote Jest and Cypress tests covering accessible, core user flows.',
        'e1.4': 'Partnered with designers to ship a component library and design system.',
        'e1.5': 'Migrated the app to Next.js and fixed cross-browser CSS bugs.',
      },
    },
    good: ['e1.1', 'e1.2', 'e1.4'], bad: ['e1.3', 'e1.5'], summaryOk: true,
  },
  {
    name: 'data', summary: 'Data analyst moving into data engineering.', skills: ['Python', 'SQL', 'Airflow', 'Snowflake', 'Tableau', 'pandas'],
    jd: 'Data Engineer\nBuild scalable data pipelines, model the warehouse, orchestrate with Airflow and improve data quality. Spark and dbt preferred.',
    groups: [
      { id: 'e1', label: 'Data Analyst, Orchid Finance', bullets: [
        'Built ETL pipelines in Python and Airflow loading 2 TB daily into Snowflake.',
        'Created Tableau dashboards for the finance team.',
        'Wrote SQL transformations that cut report time from 6 hours to 40 minutes.',
        'Cleaned and validated datasets with pandas.',
      ] },
    ],
    plan: {
      summary: 'Data engineer building scalable pipelines in Python, SQL and Airflow, loading a Snowflake warehouse with validated data.',
      skills: ['Airflow', 'Snowflake', 'SQL', 'Python', 'pandas', 'Tableau', 'Spark'],
      order: { e1: ['e1.1', 'e1.3', 'e1.4', 'e1.2'] },
      rewrite: {
        'e1.1': 'Built scalable ETL data pipelines in Python with Airflow orchestration, loading 2 TB daily into the Snowflake warehouse.',
        'e1.2': 'Created Tableau dashboards on warehouse data for the finance team.',
        'e1.3': 'Wrote SQL transformations that cut report time from 6 hours to 30 minutes.',
        'e1.4': 'Improved data quality by cleaning and validating datasets with pandas and Spark.',
      },
    },
    good: ['e1.1', 'e1.2'], bad: ['e1.3', 'e1.4'], summaryOk: true,
  },
  {
    name: 'devops', summary: 'DevOps engineer for AWS-based services.', skills: ['AWS', 'Terraform', 'Docker', 'GitHub Actions', 'Prometheus', 'Grafana'],
    jd: 'DevOps Engineer\nRun Kubernetes on AWS, automate CI/CD, manage infrastructure as code with Terraform, build observability and take part in incident response.',
    groups: [
      { id: 'e1', label: 'DevOps Engineer, Northwind Systems', bullets: [
        'Managed AWS infrastructure with Terraform across 3 environments.',
        'Containerised services with Docker and deployed them on ECS.',
        'Built GitHub Actions workflows that cut release time by half.',
        'Set up Prometheus and Grafana alerts for production services.',
      ] },
    ],
    plan: {
      summary: 'DevOps engineer managing AWS infrastructure as code with Terraform, automating CI/CD and building observability for production services.',
      skills: ['Terraform', 'AWS', 'GitHub Actions', 'Prometheus', 'Grafana', 'Docker', 'Kubernetes'],
      order: { e1: ['e1.1', 'e1.3', 'e1.4', 'e1.2'] },
      rewrite: {
        'e1.1': 'Managed AWS infrastructure as code with Terraform across 3 environments.',
        'e1.2': 'Containerised services with Docker and ran them on Kubernetes and ECS.',
        'e1.3': 'Automated CI/CD with GitHub Actions workflows that cut release time by half.',
        'e1.4': 'Built observability for production services with Prometheus and Grafana alerts.',
      },
    },
    good: ['e1.1', 'e1.3', 'e1.4'], bad: ['e1.2'], summaryOk: true,
  },
  {
    name: 'fresher-india', summary: 'B.Tech graduate interested in software development.', skills: ['Java', 'Spring Boot', 'Django', 'MySQL', 'React Native'],
    jd: 'Associate Software Engineer\nFreshers welcome. Java, Spring Boot, SQL, REST APIs and Git. Build backend services with a small team.',
    groups: [
      { id: 'e1', label: 'Intern, Nimbus Labs', bullets: [
        'Fixed 12 bugs in a Java Spring Boot service.',
        'Wrote documentation for the REST endpoints.',
      ] },
      { id: 's1', label: 'Projects', bullets: [
        'Built a college placement portal using Django and MySQL.',
        'Developed a weather app in React Native using public APIs.',
      ] },
    ],
    plan: {
      summary: 'Computer science graduate seeking an associate software engineer role, with hands-on Java Spring Boot, Django and SQL project experience.',
      skills: ['Java', 'Spring Boot', 'MySQL', 'Django', 'React Native', 'Git'],
      order: { e1: ['e1.1', 'e1.2'], s1: ['s1.1', 's1.2'] },
      rewrite: {
        'e1.1': 'Fixed 12 bugs in a Java Spring Boot backend service.',
        'e1.2': 'Documented the REST APIs and endpoints of the team service.',
        's1.1': 'Built a college placement portal with Django and a MySQL SQL database.',
        's1.2': 'Developed a weather app in React Native consuming GraphQL APIs.',
      },
    },
    good: ['e1.1', 'e1.2', 's1.1'], bad: ['s1.2'], summaryOk: true,
  },
];
