const KNOWN: Record<string, string> = {
  sql: 'SQL', aws: 'AWS', gcp: 'GCP', azure: 'Azure', 'c++': 'C++', 'c#': 'C#', '.net': '.NET', dotnet: '.NET', 'asp.net': 'ASP.NET',
  'node.js': 'Node.js', nodejs: 'Node.js', node: 'Node.js', 'react.js': 'React', reactjs: 'React', 'vue.js': 'Vue.js', 'next.js': 'Next.js',
  'ci/cd': 'CI/CD', cicd: 'CI/CD', 'rest api': 'REST APIs', 'rest apis': 'REST APIs', rest: 'REST', api: 'APIs', apis: 'APIs', etl: 'ETL', sap: 'SAP',
  html: 'HTML', html5: 'HTML5', css: 'CSS', css3: 'CSS3', 'ms excel': 'MS Excel', excel: 'MS Excel', 'microsoft excel': 'MS Excel',
  postgresql: 'PostgreSQL', postgres: 'PostgreSQL', mysql: 'MySQL', mongodb: 'MongoDB', nosql: 'NoSQL', javascript: 'JavaScript', typescript: 'TypeScript',
  github: 'GitHub', gitlab: 'GitLab', git: 'Git', 'power bi': 'Power BI', powerbi: 'Power BI', ai: 'AI', ml: 'ML', nlp: 'NLP', llm: 'LLM', llms: 'LLMs',
  devops: 'DevOps', ios: 'iOS', ui: 'UI', ux: 'UX', 'ui/ux': 'UI/UX', qa: 'QA', crm: 'CRM', erp: 'ERP', seo: 'SEO', sem: 'SEM', hr: 'HR', b2b: 'B2B', b2c: 'B2C',
  saas: 'SaaS', php: 'PHP', json: 'JSON', xml: 'XML', jira: 'Jira', linux: 'Linux', kubernetes: 'Kubernetes', docker: 'Docker', tensorflow: 'TensorFlow',
  pytorch: 'PyTorch', pyspark: 'PySpark', graphql: 'GraphQL', jquery: 'jQuery', oracle: 'Oracle', 'ms office': 'MS Office', 'microsoft office': 'MS Office',
  'power point': 'PowerPoint', powerpoint: 'PowerPoint', tableau: 'Tableau', salesforce: 'Salesforce', 'spring boot': 'Spring Boot', ec2: 'EC2', s3: 'S3',
  kpi: 'KPI', kpis: 'KPIs', gst: 'GST', sdlc: 'SDLC', oop: 'OOP', oops: 'OOPs', tcp: 'TCP', 'tcp/ip': 'TCP/IP', vba: 'VBA', bi: 'BI', fpga: 'FPGA',
};

/** Display name for a skill key ("sql" -> "SQL"); unknown keys are Title Cased. The key itself stays the URL/API id. */
export function skillName(key: string): string {
  const k = key.trim().toLowerCase();
  return KNOWN[k] ?? k.replace(/[_-]/g, ' ').replace(/(^|[\s/(])([a-z])/g, (_, a, c) => a + c.toUpperCase());
}
