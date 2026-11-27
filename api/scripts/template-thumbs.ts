/**
 * Template thumbnails: renders a made-up resume (a fictional person) with every template to <outDir>/<id>.png,
 * page 1, about 600 px wide. Needs typst (TYPST_BIN or PATH) and FONT_PATH for the sans looks; the API image has both:
 *   docker run --rm -v $PWD:$PWD -w $PWD --entrypoint sh <api image> \
 *     -c 'node_modules/.bin/tsx scripts/template-thumbs.ts /tmp/thumbs'
 * The sample goes through the same data.json + static source path as POST /v1/resume/render.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { TEMPLATES, typstSource } from '../src/saas/resume-typst';

export const SAMPLE = {
  name: 'Elena Marsh',
  headline: 'Senior Backend Engineer, distributed systems and payments',
  contact: ['elena.marsh@example.com', '+44 20 7946 0321', 'Bristol, UK', 'github.com/elenamarsh-dev'],
  summary: 'Backend engineer with 8 years building payment and data platforms in Go and Java. Led the move of a '
    + 'card-processing core to event-driven services, cut p99 latency by 60% and on-call pages by half. Enjoys '
    + 'mentoring, clear design docs and boring, reliable infrastructure.',
  skills: ['Go', 'Java', 'Kotlin', 'PostgreSQL', 'Kafka', 'Redis', 'gRPC', 'Kubernetes', 'Terraform', 'AWS', 'Prometheus', 'System design'],
  experience: [
    {
      company: 'Northwind Payments', title: 'Senior Backend Engineer', location: 'Bristol, UK (hybrid)', start: 'Mar 2021', end: 'Present',
      bullets: [
        'Led a team of 5 rebuilding the authorisation service as Go microservices on Kafka; 4,000 tx/s at peak with p99 under 80 ms.',
        'Designed idempotent retry and reconciliation flows that removed 98% of duplicate-charge tickets.',
        'Introduced SLOs and Prometheus alerting for 30 services, halving pages per on-call week.',
        'Mentored 4 engineers to mid level; ran the backend design review and wrote the service template now used by 12 teams.',
      ],
    },
    {
      company: 'Brightline Logistics', title: 'Software Engineer', location: 'London, UK', start: 'Jul 2018', end: 'Feb 2021',
      bullets: [
        'Built a route-pricing API in Java/Spring serving 12M requests a day from PostgreSQL and Redis.',
        'Moved batch jobs from cron hosts to Kubernetes CronJobs with Terraform, saving about 40% in compute.',
        'Added contract tests between 6 services, catching breaking API changes before release.',
      ],
    },
    {
      company: 'Fenwick Labs', title: 'Junior Developer', location: 'Manchester, UK', start: 'Sep 2016', end: 'Jun 2018',
      bullets: ['Shipped internal tools in Kotlin and React used by 200 support staff.', 'Automated weekly reporting with SQL and Python, saving the ops team a day a week.'],
    },
  ],
  education: [{ institution: 'University of Leeds', degree: 'BSc', field: 'Computer Science', year: '2016' }],
  sections: [
    { title: 'Projects', items: [
      'ledgerlite: an open-source double-entry ledger library in Go (1.2k GitHub stars).',
      'kafka-replay: a CLI to replay topic ranges into staging for incident reproduction.',
    ] },
    { title: 'Certifications', items: ['AWS Certified Solutions Architect, Associate (2022)'] },
  ],
  details: ['Notice period: 1 month', 'Languages: English, Spanish'],
  paper: 'a4',
};

export function render(resume: object, template: string, png: string) {
  const dir = mkdtempSync(join(tmpdir(), 'thumb-'));
  try {
    writeFileSync(join(dir, 'resume.typ'), typstSource(template as never));
    writeFileSync(join(dir, 'data.json'), JSON.stringify({ ...resume, template }));
    const fonts = process.env.FONT_PATH ? ['--font-path', process.env.FONT_PATH] : [];
    execFileSync(process.env.TYPST_BIN || 'typst', [
      'compile', '--root', dir, '--ignore-system-fonts', ...fonts,
      '--format', 'png', '--ppi', '73', '--pages', '1', join(dir, 'resume.typ'), png,
    ], { stdio: 'pipe' }); // warnings (a fallback font family) stay quiet; a failure throws with typst's stderr
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith('template-thumbs.ts')) {
  const out = process.argv[2];
  if (!out) { console.error('usage: tsx scripts/template-thumbs.ts <outDir>'); process.exit(2); }
  mkdirSync(out, { recursive: true });
  for (const id of TEMPLATES) render(SAMPLE, id, resolve(out, `${id}.png`));
  console.log(`${TEMPLATES.length} thumbnails in ${resolve(out)}`);
}
