import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import { Check, CircleCheck, Minus, Search } from 'lucide-react';
import { Page } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { CompanyLogo } from '../components/CompanyLogo';
import { primaryLocation } from '../components/JobRow';
import { useAuth } from '../context/AuthContext';
import { fetcher, type CompaniesResponse, type Job, type JobsResponse } from '../lib/api';
import { formatPrice, planById, priceFor } from '../lib/saas/plans';
import { RESUME_LIMITS } from '../lib/saas/limits';
import { useFreeCredits } from '../lib/saas/hooks';
import { cn } from '../lib/utils';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';
const pro = planById('pro');
const monthly = priceFor(pro, 'INR', 'month');

// Shown until the bot check passes, and to crawlers: the index totals and six real rows, copied on 18 Oct 2026.
// ponytail: a hand-copied snapshot; refresh it now and then. Real visitors get the index's own numbers and rows.
const SNAPSHOT_TOTALS = { active_jobs: 198_214, companies: 266 };
const SAMPLE: Job[] = [
  { id: '', company: 'Infosys', title: 'iOS Developer', location: 'BANGALORE', url: 'https://career.infosys.com/jobdesc?jobReferenceCode=INFSYS-EXTERNAL-254079', created_at: '2026-10-05T06:00:16Z' },
  { id: '', company: 'Kotak Mahindra Bank', title: 'Premier Acquisition Manager-Sales-Sales', location: 'Hassan, Karnataka, India', url: 'https://hcbt.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/257026', created_at: '2026-10-05T19:44:26Z' },
  { id: '', company: 'Bajaj Finserv', title: 'Software Engineer', location: 'Pune, MAHARASHTRA, India', url: 'https://bflcareers.peoplestrong.com/job/detail/JR00230190', created_at: '2026-10-05T22:49:42Z' },
  { id: '', company: 'Virtusa', title: 'Lead Software Engineer', location: 'Hyderabad, Telangana, India', url: 'https://www.virtusa.com/careers/job-search/global/en/job/CREQ253519/Lead-Software-Engineer', created_at: '2026-10-05T07:20:34Z' },
  { id: '', company: 'Cars24', title: 'Builder - Marketing', location: 'Gurgaon', url: 'https://careers.cars24.com/builder-marketing/?id=a6aa79dcf3f2df', created_at: '2026-10-04T15:55:29Z' },
  { id: '', company: 'Accenture', title: 'AI / ML Engineer', location: 'Hyderabad, India', url: 'https://www.accenture.com/in-en/careers/jobdetails?id=ATCI-4822036-S1848441_en&title=AI+%2F+ML+Engineer', created_at: '2026-10-05T22:31:46Z' },
];
const PANEL_SIZE = SAMPLE.length;

const INDIA_ATS = 'Darwinbox, Keka, Zoho Recruit, PeopleStrong, RippleHire, TurboHire and Zwayam';

const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** "4 minutes ago", "yesterday", "11 days ago", from the real date. A date ahead of the clock reads "just now", never in the future. */
function ago(iso: string, now = Date.now()): string {
  const secs = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (Number.isNaN(secs)) return '';
  if (secs < 60) return 'just now';
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (secs < 3600) return rtf.format(-Math.floor(secs / 60), 'minute');
  if (secs < 86_400) return rtf.format(-Math.floor(secs / 3600), 'hour');
  if (secs < 30 * 86_400) return rtf.format(-Math.floor(secs / 86_400), 'day');
  return `on ${shortDate(iso)}`;
}

/** The first part of the location, with "BANGALORE" shown as "Bangalore". */
function city(job: Job): string {
  const first = primaryLocation(job)?.split(',')[0].trim() ?? '';
  return first === first.toUpperCase() ? first.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : first;
}

function Posting({ job, sample, className }: { job: Job; sample: boolean; className?: string }) {
  const seen = job.last_verified_at || job.posted_at || job.created_at;
  const place = city(job);
  return (
    <li className={cn('relative flex gap-3.5 bg-card px-4 py-4 hover:bg-muted/60 sm:px-6', className)}>
      <CompanyLogo name={job.company} size={40} className="mt-0.5 shrink-0 rounded-xs" />
      <div className="min-w-0 flex-1">
        <h3 className="text-[16px] font-medium leading-snug text-primary-text line-clamp-2">
          <Link to={sample ? `/jobs?q=${encodeURIComponent(job.title)}` : `/jobs/${job.id}`} className="after:absolute after:inset-0">
            {job.title}
          </Link>
        </h3>
        <p className="mt-0.5 truncate text-sm text-foreground">{place ? `${job.company}, ${place}` : job.company}</p>
        <p className="mt-2 flex items-start gap-1.5 text-sm text-muted-foreground">
          <CircleCheck aria-hidden="true" className="mt-px size-4 shrink-0 text-success" />
          <span>
            Seen on{' '}
            <a href={job.url} target="_blank" rel="noopener noreferrer" className="relative z-10 underline decoration-border-strong underline-offset-4 hover:text-foreground hover:decoration-foreground">
              {job.company}’s careers site
            </a>{' '}
            <time dateTime={seen} title={new Date(seen).toLocaleString()}>{sample ? `on ${shortDate(seen)}` : ago(seen)}</time>
          </span>
        </p>
      </div>
    </li>
  );
}

/** The hero: the newest postings in India from the job index, or the saved sample until the bot check passes. */
function LatestPostings() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const opts = { revalidateOnFocus: false, shouldRetryOnError: false };
  const { data, error } = useSWR<JobsResponse>(`/v1/jobs?country=IN&limit=${PANEL_SIZE}`, fetcher, opts);
  // Same key as the jobs toolbar, so the feed opens with the count already loaded.
  const { data: index } = useSWR<CompaniesResponse>('/v1/companies?limit=1', fetcher, opts);
  const live = data?.jobs?.length ? data.jobs.slice(0, PANEL_SIZE) : null;
  const totals = index?.totals ?? SNAPSHOT_TOTALS;

  return (
    // One grid for the whole page: on very wide screens the text sits in the left column and the postings in the
    // right, the same columns the sections below use for heading and content.
    <div className="grid gap-x-16 gap-y-8 2xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] 2xl:items-start">
      <div className="2xl:pt-2">
        <h1 className="max-w-[32ch] text-[30px] font-semibold leading-[1.1] tracking-[-0.02em] text-foreground sm:text-[44px]">
          Search {totals.active_jobs.toLocaleString()} jobs, read straight from employers’ own career sites.
        </h1>
        <p className="mt-4 max-w-[62ch] text-lg leading-relaxed text-muted-foreground">
          Infosys, Kotak, Bajaj Finserv, TCS, Accenture and {Math.max(0, totals.companies - 5).toLocaleString()} more employers. CareerAgent scores each posting against your resume and tells you why.
        </p>
      </div>

      <section aria-labelledby="latest" className="overflow-hidden rounded-lg border border-border-strong bg-card shadow-sm">
        <form
          role="search"
          action="/jobs"
          onSubmit={(e) => {
            e.preventDefault();
            navigate(q.trim() ? `/jobs?q=${encodeURIComponent(q.trim())}` : '/jobs');
          }}
          className="flex gap-2 border-b border-border p-3 sm:p-4"
        >
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Search jobs</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              name="q"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Title, skill or company"
              autoComplete="off"
              className="h-12 w-full rounded-sm border border-border-strong bg-background pl-11 pr-3 text-lg text-foreground placeholder:text-muted-foreground/80 [&::-webkit-search-cancel-button]:hidden"
            />
          </label>
          <Button type="submit" variant="primary" size="lg" className="h-12 px-5">Search</Button>
        </form>

        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 pt-4 pb-3 sm:px-6">
          <h2 id="latest" className="text-base font-medium text-foreground">Latest postings in India</h2>
          {!live && (
            <p role="status" className="text-sm text-muted-foreground">
              {error ? 'A saved sample. Open the feed for the latest.' : 'A saved sample until the latest load'}
            </p>
          )}
        </div>

        <ul className="grid gap-px border-t border-border bg-border md:grid-cols-2">
          {(live ?? SAMPLE).map((job, i) => (
            <Posting key={job.id || job.url} job={job} sample={!live} className={i >= 4 ? 'max-md:hidden' : undefined} />
          ))}
        </ul>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-border px-4 py-4 sm:px-6">
          <Button asChild variant="primary" size="lg">
            <Link to="/signin">Create a free account</Link>
          </Button>
          <Button asChild variant="secondary" size="lg">
            <Link to="/jobs">Browse all jobs</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}

type Cell = boolean | string;
// Real limits only (plans.ts, limits.ts). Free has no saved searches or alerts, so they are not listed.
const planRows = (freeCredits: number): [string, Cell, Cell][] => [
  ['Search and filter every posting', true, true],
  ['Application pipeline and follow-up reminders', true, true],
  ['Autofill in the browser extension (you click Submit)', true, true],
  ['Export your data any time', true, true],
  ['Resumes kept in your account', String(RESUME_LIMITS.free), String(RESUME_LIMITS.pro)],
  ['AI credits a month (one per score or draft)', freeCredits > 0 ? String(freeCredits) : false, pro.credits.toLocaleString()],
  ['Match score with the reasons, for any posting', freeCredits > 0, true],
  ['Cover letters, answers and outreach drafts', freeCredits > 0, true],
  ['Fill your profile from your resume', freeCredits > 0, true],
];

function Mark({ v, plan }: { v: Cell; plan: string }) {
  if (typeof v === 'string') return <span className="tabular-nums text-foreground">{v}</span>;
  return v ? <Check aria-label={`In ${plan}`} className="inline size-4 text-success" /> : <Minus aria-label={`Not in ${plan}`} className="inline size-4 text-muted-foreground" />;
}

const DIFFERENCES = [
  ['You press Submit', 'The extension fills the form from your profile and stops there. Nothing goes to an employer in your name without you.'],
  ['Fewer, better, first', 'Each score comes with the skills you bring and the ones they also want, so your evening goes on the ten postings worth it, while they are new.'],
  ['Every posting links to its source', 'Each one shows the employer’s own site and when we last saw it there. Roles that close there leave the feed, and “always hiring” reposts don’t pass as new.'],
  ['Drafts from your own resume', 'Cover letters and answers are written from your profile and the posting, and you edit them before they go anywhere.'],
  ['Pricing you can leave', 'No ads, and your resume is never sold. Cancel Pro from Account at any time; it runs to the end of the period you paid for.'],
] as const;

const INDIA = [
  ['CTC in lakhs, notice in days', 'Current and expected CTC in LPA, notice period, serving notice and last working day are profile fields, kept in the units Indian application forms ask for. The next extension release fills them in.'],
  ['Indian hiring systems', `The index reads ${INDIA_ATS}, plus company portals the global job sites skip. The extension fills Greenhouse, Lever and Ashby forms today; Darwinbox and Keka come with its next release.`],
  ['Not only software jobs', 'Banking, sales, operations, HR and support roles from Kotak, Bajaj Finserv, Cars24 and others sit beside the engineering ones, for freshers and mid-career alike.'],
] as const;

const FORM_EXAMPLE = [
  ['Current CTC (LPA)', '8.5'],
  ['Expected CTC (LPA)', '12'],
  ['Notice period (days)', '30'],
  ['Currently serving notice?', 'No'],
  ['Preferred location', 'Bengaluru'],
] as const;

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: 'Is it really free?',
    a: <>Browsing, filters, your application pipeline, follow-ups and extension autofill are free, with no card. Pro adds the AI features: match scores, drafts and resume import. See <Link to="/pricing" className={a}>plans and prices</Link>.</>,
  },
  {
    q: 'What happens to my data?',
    a: <>Without an account, everything stays in your browser. With one, we store your email, your matching profile (headline, skills, roles, locations, exclusions), the match scores we compute and your billing records. AI runs on Google Gemini’s paid tier in the US. The <Link to="/privacy" className={a}>privacy policy</Link> lists every field, every processor and how long each is kept.</>,
  },
  {
    q: 'Is my resume uploaded?',
    a: `Filling your profile from a resume reads the file in your browser and sends only its text, with the one AI request that reads it. The file itself is stored only if you keep resumes in your account (${RESUME_LIMITS.free} on Free, ${RESUME_LIMITS.pro} on Pro), and you can delete them there.`,
  },
  {
    q: 'Can I delete everything?',
    a: <>Yes. Deleting your account from Account is immediate and removes your profile, scores and history; only invoices are kept, because tax law requires it. Browser data is erased from <Link to="/settings#data" className={a}>Settings</Link>.</>,
  },
  {
    q: 'Who is it for?',
    a: 'Anyone 18 or older looking for work, especially in India: freshers to mid-career, tech and non-tech.',
  },
  {
    q: 'Can I run it myself?',
    a: 'Yes. CareerAgent is open source under the MIT license (the self-host link is at the foot of the page): run it on your own machine with your own AI key, get alerts on Telegram, and your resume, scores and drafts never leave it.',
  },
];

/** A section with its heading in a left column and the content beside it on wide screens. */
function Band({ id, title, intro, children }: { id: string; title: string; intro?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-16 grid gap-x-16 gap-y-6 border-t border-border pt-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <div>
        <h2 id={id} className="max-w-[20ch] text-2xl font-semibold tracking-tight text-foreground">{title}</h2>
        {intro && <p className="mt-3 max-w-[48ch] text-base leading-relaxed text-muted-foreground">{intro}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

function Points({ items, className }: { items: readonly (readonly [string, string])[]; className?: string }) {
  return (
    <dl className={cn('grid gap-x-10 gap-y-6', className)}>
      {items.map(([t, body]) => (
        <div key={t}>
          <dt className="text-lg font-medium text-foreground">{t}</dt>
          <dd className="mt-1.5 max-w-[60ch] text-base leading-relaxed text-muted-foreground">{body}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The front door for visitors: the latest postings first, then what it costs and how it differs. Signed-in users go straight to the jobs. */
export function Landing() {
  const { session } = useAuth();
  const freeCredits = useFreeCredits();
  if (session) return <Navigate to="/jobs" replace />;

  return (
    <Page width="full">
      <div className="pt-2 sm:pt-8">
        <LatestPostings />
      </div>

      <Band
        id="plans"
        title="Free and Pro"
        intro={<>Everything that doesn’t need AI is free. Pro adds the AI{monthly ? ` for ${formatPrice(monthly)} a month` : ''}. <Link to="/pricing" className={a}>See plans and prices</Link>.</>}
      >
        <table className="w-full max-w-[760px] text-left text-base">
          <caption className="sr-only">What Free and Pro include</caption>
          <thead>
            <tr className="border-b border-border-strong text-sm text-muted-foreground">
              <th scope="col" className="py-2 pr-4 font-normal">Feature</th>
              <th scope="col" className="w-16 py-2 text-center font-medium text-foreground sm:w-24">Free</th>
              <th scope="col" className="w-16 py-2 text-center font-medium text-foreground sm:w-24">Pro</th>
            </tr>
          </thead>
          <tbody>
            {planRows(freeCredits).map(([label, free, paid]) => (
              <tr key={label} className="border-b border-border">
                <th scope="row" className="py-3 pr-4 font-normal text-foreground">{label}</th>
                <td className="py-3 text-center"><Mark v={free} plan="Free" /></td>
                <td className="py-3 text-center"><Mark v={paid} plan="Pro" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Band>

      <Band
        id="differ"
        title="How we differ from auto-apply bots"
        intro="Auto-apply tools send hundreds of applications a week in your name. Many are screened out unread, and people report hundreds sent with no interviews to show for it."
      >
        <Points items={DIFFERENCES} className="sm:grid-cols-2" />
      </Band>

      <Band id="india" title="Made for applying in India">
        <div className="grid gap-x-10 gap-y-8 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Points items={INDIA} />
          <figure className="self-start rounded-md border border-border bg-card">
            <dl className="divide-y divide-border">
              {FORM_EXAMPLE.map(([label, value]) => (
                <div key={label} className="flex items-center justify-between gap-4 px-4 py-2.5">
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="rounded-xs bg-tint-green px-2 py-0.5 text-sm tabular-nums text-foreground">{value}</dd>
                </div>
              ))}
            </dl>
            <figcaption className="border-t border-border px-4 py-3 text-sm text-muted-foreground">
              An example: the CTC and notice questions on a Keka form, filled from a profile by the next extension release. You check them and click Submit.
            </figcaption>
          </figure>
        </div>
      </Band>

      <Band id="faq" title="Questions">
        <div className="max-w-[760px] divide-y divide-border border-y border-border">
          {FAQ.map((f) => (
            <details key={f.q} className="group py-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-lg font-medium text-foreground [&::-webkit-details-marker]:hidden">
                {f.q}
                <span aria-hidden="true" className="text-muted-foreground transition-transform group-open:rotate-45">+</span>
              </summary>
              <p className="mt-2 max-w-prose text-base leading-relaxed text-muted-foreground">{f.a}</p>
            </details>
          ))}
        </div>
        <p className="mt-6 text-base text-muted-foreground">
          See <Link to="/portals" className={a}>every company we index</Link>, or <Link to="/about" className={a}>how the index is built</Link>.
        </p>
      </Band>

      <section aria-labelledby="start" className="mt-16 mb-4 flex flex-col items-start gap-4 border-t border-border pt-10 sm:flex-row sm:items-center sm:justify-between">
        <h2 id="start" className="text-2xl font-semibold tracking-tight text-foreground">Start with a free account.</h2>
        <div className="flex flex-wrap gap-3">
          <Button asChild variant="primary" size="lg">
            <Link to="/signin">Create a free account</Link>
          </Button>
          <Button asChild variant="secondary" size="lg">
            <Link to="/jobs">Browse jobs</Link>
          </Button>
        </div>
      </section>
    </Page>
  );
}
