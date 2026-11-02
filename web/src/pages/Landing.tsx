import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import { CircleCheck, Search, Building2, Sparkles, ScanSearch, FileText, KanbanSquare, MousePointerClick, type LucideIcon } from 'lucide-react';
import { Page } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { AutofillDemo } from '../components/AutofillDemo';
import { CompanyLogo } from '../components/CompanyLogo';
import { primaryLocation } from '../components/JobRow';
import { useAuth } from '../context/AuthContext';
import { DEFAULT_FEED_URL, defaultFeedFetcher, fetcher, type CompaniesResponse, type Job, type JobsResponse } from '../lib/api';
import { fetchOverview } from '../lib/statsApi';
import type { Overview } from '../lib/stats';
import { cn } from '../lib/utils';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

// Shown until the bot check passes, and to crawlers: the index totals and six real rows, copied on 20 Oct 2026.
// Refresh these numbers when the corpus changes materially (live: /v1/companies?limit=1 totals), or the page shows one count, then another.
// ponytail: a hand-copied snapshot; refresh it now and then. Real visitors get the index's own numbers and rows,
// except the remote count, which has no endpoint of its own.
const SNAPSHOT_TOTALS = { active_jobs: 279_640, companies: 264 };
const SAMPLE: Job[] = [
  { id: '', company: 'Infosys', title: 'iOS Developer', location: 'BANGALORE', url: 'https://career.infosys.com/jobdesc?jobReferenceCode=INFSYS-EXTERNAL-254079', created_at: '2026-10-05T06:00:16Z' },
  { id: '', company: 'Kotak Mahindra Bank', title: 'Premier Acquisition Manager-Sales-Sales', location: 'Hassan, Karnataka, India', url: 'https://hcbt.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/257026', created_at: '2026-10-05T19:44:26Z' },
  { id: '', company: 'Bajaj Finserv', title: 'Software Engineer', location: 'Pune, MAHARASHTRA, India', url: 'https://bflcareers.peoplestrong.com/job/detail/JR00230190', created_at: '2026-10-05T22:49:42Z' },
  { id: '', company: 'Virtusa', title: 'Lead Software Engineer', location: 'Hyderabad, Telangana, India', url: 'https://www.virtusa.com/careers/job-search/global/en/job/CREQ253519/Lead-Software-Engineer', created_at: '2026-10-05T07:20:34Z' },
  { id: '', company: 'Cars24', title: 'Builder - Marketing', location: 'Gurgaon', url: 'https://careers.cars24.com/builder-marketing/?id=a6aa79dcf3f2df', created_at: '2026-10-04T15:55:29Z' },
  { id: '', company: 'Accenture', title: 'AI / ML Engineer', location: 'Hyderabad, India', url: 'https://www.accenture.com/in-en/careers/jobdetails?id=ATCI-4822036-S1848441_en&title=AI+%2F+ML+Engineer', created_at: '2026-10-05T22:31:46Z' },
];
const PANEL_SIZE = SAMPLE.length;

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

/** Visitors on Indian time see India's newest postings; everyone else the newest worldwide. ponytail: timezone, not geo-IP. */
const IN_INDIA = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Calcutta' || Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Kolkata'; } catch { return false; } })();

/** The hero: the newest postings from the job index, or the saved sample until the bot check passes. */
function LatestPostings({ totals }: { totals: { active_jobs: number; companies: number } }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const opts = { revalidateOnFocus: false, shouldRetryOnError: false };
  // The public default feed: no bot check and not counted against a visitor's searches. India first on Indian time.
  const { data, error } = useSWR<JobsResponse>(DEFAULT_FEED_URL, defaultFeedFetcher, opts);
  const inIndia = IN_INDIA && data?.jobs ? data.jobs.filter((j) => j.country_code === 'IN') : [];
  const indiaOnly = inIndia.length >= PANEL_SIZE || (IN_INDIA && !data);
  const newest = inIndia.length >= PANEL_SIZE ? inIndia : data?.jobs;
  const live = newest?.length ? newest.slice(0, PANEL_SIZE) : null;

  return (
    // One grid for the whole page: on very wide screens the text sits in the left column and the postings in the
    // right, the same columns the sections below use for heading and content.
    <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:items-start">
      <div className="lg:pt-2">
        <h1 className="max-w-[32ch] text-[30px] font-semibold leading-[1.1] tracking-[-0.02em] text-foreground sm:text-[44px]">
          Search {totals.active_jobs.toLocaleString()} jobs, straight from company career sites.
        </h1>
        <p className="mt-4 max-w-[62ch] text-lg leading-relaxed text-muted-foreground">
          {totals.companies.toLocaleString()} employers across India, from Accenture, Google and Deutsche Bank to Infosys and TCS, plus remote roles open to India.
          Each match score lists the skills you bring and the ones the job still wants.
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
          <h2 id="latest" className="text-base font-medium text-foreground">{indiaOnly ? 'Latest postings in India' : 'Latest postings'}</h2>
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
            <Link to="/signin">Create an account</Link>
          </Button>
          <Button asChild variant="secondary" size="lg">
            <Link to="/jobs">Browse all jobs</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}

/** "178k+" from a total: the thousands, rounded down. */
const thousands = (n: number) => `${Math.floor(n / 1000)}k+`;

const FEATURES: { icon: LucideIcon; title: string; body: (jobs: string) => string; to?: string }[] = [
  { icon: Building2, title: 'Search jobs straight from employers', body: (j) => `${j} postings straight from company career sites. Filter by country, workplace and date. Every posting links to its source.` },
  { icon: Sparkles, title: 'A ranked list made for you', body: () => 'Add your resume once. Jobs are ranked against your skills, target roles and experience, with the skills you have and the ones the job still wants.' },
  { icon: ScanSearch, title: 'AI evaluation', body: () => 'Ask for a full read of any posting against your profile: a score, why, and the gaps.' },
  { icon: FileText, title: 'Tailored resume and cover letter', body: () => 'Drafts written from your own profile and the posting. You edit before sending.' },
  { icon: KanbanSquare, title: 'Track every application', body: () => 'A simple pipeline from saved to offer, with notes and follow-ups.' },
  { icon: MousePointerClick, title: 'Autofill with the browser extension', body: () => 'Fills application forms from your profile and stops before Submit. Nothing is sent without you. Installed from the Chrome Web Store.', to: '/extension' },
];

const DIFFERENCES = [
  ['You press Submit', 'The extension fills the form from your profile and stops there. Nothing goes to an employer in your name without you.'],
  ['Fewer, better, first', 'Each score comes with the skills you bring and the ones they also want, so your evening goes on the ten postings worth it, while they are new.'],
  ['Every posting links to its source', 'Each one shows the employer’s own site and when we last saw it there. Roles that close there leave the feed.'],
  ['Drafts from your own resume', 'Cover letters and answers are written from your profile and the posting, and you edit them before they go anywhere.'],
  ['No ads, no selling', 'No ads, and your resume is never sold. Delete your account and everything in it goes with it.'],
] as const;

const FORMS = [
  ['Salary in the units the form asks for', 'Current and expected CTC in LPA, the way Indian forms ask, is in your profile today; salary in other currencies is coming. Notice period, serving notice and last working day are profile fields too, and the extension fills them in.'],
  ['Work authorization and sponsorship', 'Whether you can work in a country, and whether you will need a visa, are set once in your profile and used to answer the eligibility and sponsorship questions forms ask.'],
  ['Screening questions', 'Free-text questions like “Why this role?” get a draft written from your resume and the posting, for you to edit before you submit.'],
  ['Strong in India', 'Jobs from company career sites, including Indian hiring systems. On forms like Keka, the extension’s toolbar button or Alt+Shift+F fills the usual fields.'],
  ['Beyond software', 'Banking, consulting, sales, operations, HR and support roles at employers like Deutsche Bank, Barclays, Deloitte, EY and Kotak sit beside the engineering ones, for new graduates and mid-career alike.'],
] as const;

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: 'Is it free?',
    a: 'Yes. CareerAgent is free: search, your ranked For you list, AI evaluations, tailored resumes and cover letters, and the tracker.',
  },
  {
    q: 'Where do the jobs come from?',
    a: <>From company career sites, not from job boards or recruiting agencies. Each posting links to its source and shows when we last saw it there; roles that close there leave the feed. See <Link to="/portals" className={a}>every company we index</Link>.</>,
  },
  {
    q: 'How does the match score work?',
    a: 'Each job gets an estimate from your skills, target roles and experience, with the skills you have and the ones the job still wants. When you ask for an AI evaluation, the AI reads the whole posting against your profile and gives a score, the reasons and the gaps.',
  },
  {
    q: 'Does it apply to jobs for me?',
    a: 'No. The browser extension fills the application form from your profile and stops there. You check it and press Submit yourself, so nothing goes to an employer in your name without you.',
  },
  {
    q: 'Where are the jobs?',
    a: 'India, plus remote roles open to people in India. Filter by city, work mode and experience on any list.',
  },
  {
    q: 'Who is it for?',
    a: 'Anyone looking for work, from new graduates to mid-career, in tech and outside it.',
  },
  {
    q: 'What happens to my data and my resume?',
    a: <>You can browse and search jobs without an account. Your profile, pipeline, scores and drafts are kept in your account so every device shows the same; what you write is encrypted, we never sell your data or show ads, and deleting your account deletes all of it. <Link to="/help/privacy-and-deleting-your-account" className={a}>Privacy and deleting your account</Link> sums it up; the <Link to="/privacy" className={a}>privacy policy</Link> lists every field and processor.</>,
  },
  {
    q: 'How do I report a problem or suggest something?',
    a: <>Use <Link to="/report" className={a}>Report a problem</Link>, also linked in the banner at the top of every page. For a posting that is closed or wrong, use the flag on the posting itself.</>,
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

/** Live numbers from the stats snapshot (rebuilt hourly) and the biggest categories as one-tap searches. Renders nothing until the snapshot loads or when it is unavailable. */
function LiveStrip({ data }: { data?: Overview }) {
  if (!data?.jobs) return null;
  const n = (v: number) => v.toLocaleString();
  const stats: [string, string][] = [[n(data.jobs), 'open jobs'], [n(data.companies), 'companies'], [n(data.sources), 'job platforms'], ...(data.added_24h ? [[`+${n(data.added_24h)}`, 'added in the last 24 hours'] as [string, string]] : [])];
  return (
    <section aria-label="Live totals" className="mt-8 grid gap-x-16 gap-y-5 border-t border-border pt-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <dl className="flex flex-wrap gap-x-8 gap-y-4 self-start">
        {stats.map(([v, label]) => (
          <div key={label}>
            <dd className="text-2xl font-medium tabular-nums tracking-tight text-foreground">{v}</dd>
            <dt className="text-sm text-muted-foreground">{label}</dt>
          </div>
        ))}
      </dl>
      <div className="min-w-0">
      <ul className="flex flex-wrap gap-2">
        {data.by_category.slice(0, 8).map((c) => (
          <li key={c.key}>
            <Link to={`/jobs?q=${encodeURIComponent(c.key.replace(/_/g, ' '))}`} className="inline-flex h-8 items-center gap-2 rounded-full border border-border bg-card px-3 text-sm text-foreground hover:bg-muted">
              {c.key.replace(/_/g, ' ')} <span className="tabular-nums text-muted-foreground">{n(c.count)}</span>
            </Link>
          </li>
        ))}
      </ul>
      {data.updated_at && <p className="mt-3 text-xs text-muted-foreground">Counted {new Date(data.updated_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}, straight from company career sites.</p>}
      </div>
    </section>
  );
}

/** The front door for visitors: the latest postings first, then what it costs and how it differs. Signed-in users go straight to the jobs. */
export function Landing() {
  const { session } = useAuth();
  // Same key as the jobs toolbar. The snapshot shows (static, no animation) until the live totals arrive, then swaps in place.
  const opts = { revalidateOnFocus: false, shouldRetryOnError: false };
  const { data: index } = useSWR<CompaniesResponse>('/v1/companies?limit=1', fetcher, opts);
  // One source for every number on the page: the stats snapshot (visible jobs), else the index totals, else the copied snapshot.
  const { data: overview } = useSWR('/v1/stats/overview', () => fetchOverview(), { refreshInterval: 60_000, ...opts });
  const totals = overview?.jobs ? { active_jobs: overview.jobs, companies: overview.companies } : index?.totals ?? SNAPSHOT_TOTALS;
  if (session) return <Navigate to="/jobs" replace />;

  return (
    <Page width="full">
      <div className="pt-2 sm:pt-8">
        <LatestPostings totals={totals} />
        <LiveStrip data={overview} />
      </div>

      <Band id="what" title="What you can do" intro="Find the jobs worth your time, then apply with less typing. Everything here is free.">
        <ul className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
          {FEATURES.map(({ icon: Icon, title, body, to }) => (
            <li key={title}>
              <h3 className="flex items-center gap-2 text-lg font-medium text-foreground">
                <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                {to ? <Link to={to} className="underline-offset-4 hover:underline">{title}</Link> : title}
              </h3>
              <p className="mt-1.5 max-w-[60ch] text-base leading-relaxed text-muted-foreground">{body(thousands(totals.active_jobs))}</p>
            </li>
          ))}
        </ul>
      </Band>

      <Band
        id="differ"
        title="How we differ from auto-apply bots"
        intro="Auto-apply tools send hundreds of applications a week in your name. Many are screened out unread, and people report hundreds sent with no interviews to show for it."
      >
        <Points items={DIFFERENCES} className="sm:grid-cols-2" />
      </Band>

      <Band id="forms" title="Made for the forms you actually fill">
        <div className="grid gap-x-10 gap-y-8 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Points items={FORMS} />
          <figure className="self-start">
            <AutofillDemo />
            <figcaption className="mt-3 text-sm text-muted-foreground">
              Sample data. The extension fills Greenhouse, Lever, Ashby and Workday forms, and
              other sites when you click its toolbar button. It stops there: you check the form and click Submit.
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
          Questions are answered in the{' '}
          <Link to="/help" className={a}>help centre</Link>. See <Link to="/portals" className={a}>every company we index</Link>, or{' '}
          <Link to="/about" className={a}>where the jobs come from</Link>.
        </p>
      </Band>

      <section aria-labelledby="start" className="mt-16 mb-4 flex flex-col items-start gap-4 border-t border-border pt-10 sm:flex-row sm:items-center sm:justify-between">
        <h2 id="start" className="text-2xl font-semibold tracking-tight text-foreground">Start with your resume.</h2>
        <div className="flex flex-wrap gap-3">
          <Button asChild variant="primary" size="lg">
            <Link to="/signin">Create an account</Link>
          </Button>
          <Button asChild variant="secondary" size="lg">
            <Link to="/jobs">Browse jobs</Link>
          </Button>
        </div>
      </section>
    </Page>
  );
}
