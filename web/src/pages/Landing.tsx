import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import { Search, Building2, Sparkles, ScanSearch, FileText, KanbanSquare, MousePointerClick, Pause, Play, Bot, type LucideIcon } from 'lucide-react';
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
import { BETA_FREE } from '../lib/beta';
import { PLANS, formatPrice } from '../lib/saas/plans';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

// Shown until the bot check passes, and to crawlers: the index totals and six real rows, copied on 3 Nov 2026.
// Refresh these numbers when the corpus changes materially (live: /v1/companies?limit=1 totals), or the page shows one count, then another.
// ponytail: a hand-copied snapshot; refresh it now and then. Real visitors get the index's own numbers and rows,
// except the remote count, which has no endpoint of its own.
const SNAPSHOT_TOTALS = { active_jobs: 375_000, companies: 11_000 };
const SAMPLE: Job[] = [
  { id: '', company: 'Infosys', title: 'iOS Developer', location: 'BANGALORE', url: 'https://career.infosys.com/jobdesc?jobReferenceCode=INFSYS-EXTERNAL-254079', created_at: '2026-10-05T06:00:16Z' },
  { id: '', company: 'Kotak Mahindra Bank', title: 'Premier Acquisition Manager-Sales-Sales', location: 'Hassan, Karnataka, India', url: 'https://hcbt.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/257026', created_at: '2026-10-05T19:44:26Z' },
  { id: '', company: 'Bajaj Finserv', title: 'Software Engineer', location: 'Pune, MAHARASHTRA, India', url: 'https://bflcareers.peoplestrong.com/job/detail/JR00230190', created_at: '2026-10-05T22:49:42Z' },
  { id: '', company: 'Virtusa', title: 'Lead Software Engineer', location: 'Hyderabad, Telangana, India', url: 'https://www.virtusa.com/careers/job-search/global/en/job/CREQ253519/Lead-Software-Engineer', created_at: '2026-10-05T07:20:34Z' },
  { id: '', company: 'Cars24', title: 'Builder - Marketing', location: 'Gurgaon', url: 'https://careers.cars24.com/builder-marketing/?id=a6aa79dcf3f2df', created_at: '2026-10-04T15:55:29Z' },
  { id: '', company: 'Accenture', title: 'AI / ML Engineer', location: 'Hyderabad, India', url: 'https://www.accenture.com/in-en/careers/jobdetails?id=ATCI-4822036-S1848441_en&title=AI+%2F+ML+Engineer', created_at: '2026-10-05T22:31:46Z' },
];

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

const basic = PLANS.find((p) => p.id === 'basic')!.prices[0];
const pro = PLANS.find((p) => p.id === 'pro')!.prices;
const passPrices = `Basic is ${formatPrice(basic)} for 30 days; Pro is ${formatPrice(pro[0])} for 30 days or ${formatPrice(pro[1])} for 90 days`;

/** One just-added posting: logo, title, employer and place, and how long ago we saw it. */
function Row({ job, sample }: { job: Job; sample: boolean }) {
  const seen = job.last_verified_at || job.posted_at || job.created_at;
  const place = city(job);
  return (
    <li className="relative flex items-center gap-3.5 bg-card px-4 py-3 hover:bg-muted/60 sm:px-5">
      <CompanyLogo name={job.company} size={36} className="shrink-0 rounded-xs" />
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-base font-medium text-foreground">
          <Link to={sample ? `/jobs?q=${encodeURIComponent(job.title)}` : `/jobs/${job.id}`} className="after:absolute after:inset-0">{job.title}</Link>
        </h3>
        <p className="truncate text-sm text-muted-foreground">{place ? `${job.company} · ${place}` : job.company}</p>
      </div>
      <time dateTime={seen} title={new Date(seen).toLocaleString()} className="shrink-0 text-sm tabular-nums text-muted-foreground">
        {sample ? shortDate(seen) : ago(seen)}
      </time>
    </li>
  );
}

const ROWS = 8;

/** The newest postings, refreshed while the page is open. Falls back to the saved sample until the feed loads. */
function JustAdded() {
  const [paused, setPaused] = useState(false);
  const { data, error } = useSWR<JobsResponse>(DEFAULT_FEED_URL, defaultFeedFetcher, {
    revalidateOnFocus: false, shouldRetryOnError: false, refreshInterval: paused ? 0 : 30_000,
  });
  // A relative time ("5 minutes ago") must keep moving between refreshes.
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 15_000); return () => clearInterval(t); }, []);
  const live = data?.jobs?.length ? data.jobs.slice(0, ROWS) : null;
  return (
    <section aria-labelledby="added" className="mx-auto mt-14 max-w-[820px]">
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 id="added" className="text-xl font-semibold tracking-tight text-foreground">Just added</h2>
        {live ? (
          <button type="button" onClick={() => setPaused((p) => !p)} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
            {paused ? <Play aria-hidden="true" className="size-3.5" /> : <Pause aria-hidden="true" className="size-3.5" />}
            {paused ? 'Resume updates' : 'Pause updates'}
          </button>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">{error ? 'A saved sample. Open the feed for the latest.' : 'A saved sample until the latest load'}</p>
        )}
      </div>
      <ul aria-live="off" className="grid grid-cols-[minmax(0,1fr)] gap-px overflow-hidden rounded-lg border border-border bg-border">
        {(live ?? SAMPLE).map((job) => <Row key={job.id || job.url} job={job} sample={!live} />)}
      </ul>
      <p className="mt-3 text-sm text-muted-foreground">
        Each one links to the employer’s own site. <Link to="/jobs" className={a}>Browse all jobs</Link>
      </p>
    </section>
  );
}

/** Employers with a bundled, crisp logo: the hero's wall of names job seekers know. */
const WALL = [
  'Google', 'HCLTech', 'Microsoft', 'TCS', 'Amazon', 'Accenture', 'Flipkart', 'Stripe', 'Wipro', 'Apple', 'Razorpay', 'Deloitte',
  'Swiggy', 'Atlassian', 'Goldman Sachs', 'Cognizant', 'Uber', 'Salesforce', 'PhonePe', 'Nvidia', 'Zoho', 'Spotify',
  'Kotak Mahindra Bank', 'Adobe', 'Paytm', 'Databricks', 'Capgemini', 'Airbnb', 'Groww', 'Oracle', 'CRED', 'Visa',
];
const tile = 'size-14 rounded-xl border border-border bg-white p-2 shadow-sm';

/** Two columns of logos that drift past, one up and one down. Decorative: hidden from assistive tech, still when motion is reduced. */
function LogoWall({ names, side, reverse }: { names: string[]; side: 'left' | 'right'; reverse?: boolean }) {
  const pair = [...names, ...names]; // the list twice: the loop restarts on an identical frame
  return (
    <div
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute inset-y-0 hidden w-[132px] overflow-hidden xl:block [mask-image:linear-gradient(to_bottom,transparent,black_22%,black_78%,transparent)]',
        side === 'left' ? 'right-[calc(50%+440px)]' : 'left-[calc(50%+440px)]',
      )}
    >
      <ul className={cn('grid grid-cols-2 gap-3 pb-3 [&>li:nth-child(even)]:translate-y-8', reverse ? 'ca-drift-down' : 'ca-drift-up')}>
        {pair.map((n, i) => (
          <li key={`${n}-${i}`}><CompanyLogo name={n} size={56} className={tile} /></li>
        ))}
      </ul>
    </div>
  );
}

/** The same names as one row, for screens too narrow for the side walls. */
function LogoRow() {
  const pair = [...WALL, ...WALL];
  return (
    <div aria-hidden="true" className="mt-8 overflow-hidden xl:hidden [mask-image:linear-gradient(to_right,transparent,black_12%,black_88%,transparent)]">
      <ul className="ca-drift-x flex w-max gap-3 pr-3">
        {pair.map((n, i) => <li key={`${n}-${i}`}><CompanyLogo name={n} size={48} className="size-12 rounded-xl border border-border bg-white p-1.5 shadow-sm" /></li>)}
      </ul>
    </div>
  );
}

/** The hero: one search box, and the biggest categories and places as one-tap searches. */
function Hero({ data, totals }: { data?: Overview; totals: { active_jobs: number; companies: number } }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const n = (v: number) => v.toLocaleString();
  const chip = 'inline-flex h-8 items-center gap-2 rounded-full border border-border bg-card px-3 text-sm text-foreground hover:bg-muted';
  const categories = data?.by_category.slice(0, 6) ?? [];
  const places = data?.by_city.slice(0, 5) ?? [];
  return (
    <div className="relative">
      <LogoWall names={WALL.filter((_, i) => i % 2 === 0)} side="left" />
      <LogoWall names={WALL.filter((_, i) => i % 2 === 1)} side="right" reverse />
    <div className="relative mx-auto max-w-[760px] text-center">
      <h1 className="text-[32px] font-semibold leading-[1.08] tracking-[-0.02em] text-foreground sm:text-[48px]">Every job, straight from the company.</h1>
      <p className="mx-auto mt-4 max-w-[56ch] text-lg leading-relaxed text-muted-foreground">
        {totals.active_jobs.toLocaleString()} open roles from {totals.companies.toLocaleString()} employers’ own career sites, worldwide and strongest in India,
        including remote. Scored against your resume, with the skills you bring and the ones the job still wants.
      </p>
      <form
        role="search"
        action="/jobs"
        onSubmit={(e) => { e.preventDefault(); navigate(q.trim() ? `/jobs?q=${encodeURIComponent(q.trim())}` : '/jobs'); }}
        className="mx-auto mt-8 flex max-w-[640px] gap-2 rounded-lg border border-border-strong bg-card p-2 shadow-sm"
      >
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">Search jobs</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search" name="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title, skill or company" autoComplete="off"
            className="h-12 w-full rounded-sm bg-transparent pl-11 pr-3 text-lg text-foreground placeholder:text-muted-foreground/80 focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
        </label>
        <Button type="submit" variant="primary" size="lg" className="h-12 px-6">Search</Button>
      </form>
      {(categories.length > 0 || places.length > 0) && (
        <div className="mx-auto mt-6 flex max-w-[760px] flex-wrap justify-center gap-2">
          <Link to="/jobs?workplace_type=remote" className={chip}>Remote</Link>
          {places.map((c) => (
            <Link key={c.key} to={`/jobs?cities=${encodeURIComponent(c.key)}`} className={chip}>
              {c.key} <span className="tabular-nums text-muted-foreground">{n(c.count)}</span>
            </Link>
          ))}
          {categories.map((c) => (
            <Link key={c.key} to={`/jobs?q=${encodeURIComponent(c.key.replace(/_/g, ' '))}`} className={chip}>
              {c.key.replace(/_/g, ' ')} <span className="tabular-nums text-muted-foreground">{n(c.count)}</span>
            </Link>
          ))}
        </div>
      )}
      <LogoRow />
    </div>
    </div>
  );
}

/** The catalogue today, from the hourly stats snapshot. Renders nothing until it loads. */
function Catalogue({ data }: { data?: Overview }) {
  if (!data?.jobs) return null;
  const n = (v: number) => v.toLocaleString();
  const stats: [string, string][] = [[n(data.jobs), 'open jobs'], [n(data.companies), 'companies'], [n(data.sources), 'job platforms'], ...(data.added_24h ? [[`+${n(data.added_24h)}`, 'added in 24 hours'] as [string, string]] : [])];
  return (
    <section aria-label="Live totals" className="mx-auto mt-14 max-w-[820px]">
      <dl className="grid grid-cols-3 divide-x divide-border overflow-hidden rounded-lg border border-border bg-card" style={{ gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))` }}>
        {stats.map(([v, label]) => (
          <div key={label} className="px-3 py-5 text-center sm:py-6">
            <dd className="whitespace-nowrap text-xl font-medium tabular-nums tracking-tight text-foreground min-[420px]:text-2xl sm:text-4xl">{v}</dd>
            <dt className="mt-1 text-xs text-muted-foreground sm:text-sm">{label}</dt>
          </div>
        ))}
      </dl>
      {data.updated_at && <p className="mt-3 text-center text-xs text-muted-foreground">Counted {new Date(data.updated_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}, straight from company career sites.</p>}
    </section>
  );
}

/** "178k+" from a total: the thousands, rounded down. */
const thousands = (n: number) => `${Math.floor(n / 1000)}k+`;

const FEATURES: { icon: LucideIcon; title: string; body: (jobs: string) => string; to?: string }[] = [
  { icon: Building2, title: 'Search jobs straight from employers', body: (j) => `${j} postings straight from company career sites, worldwide. Filter by country, city, workplace and date. Every posting links to its source.` },
  { icon: Sparkles, title: 'A ranked list made for you', body: () => 'Add your resume once. Jobs are ranked against your skills, target roles and experience, with the skills you have and the ones the job still wants.' },
  { icon: ScanSearch, title: 'AI evaluation', body: () => 'Ask for a full read of any posting against your profile: a score, why, and the gaps.' },
  { icon: FileText, title: 'Tailored resume and cover letter', body: () => 'Your own resume, reordered and reworded for the posting, with every change checked against what your resume says. You edit before sending.' },
  { icon: KanbanSquare, title: 'Track every application', body: () => 'A simple pipeline from saved to offer, with notes and follow-ups.' },
  { icon: MousePointerClick, title: 'Autofill with the browser extension', body: () => 'Fills application forms from your profile and stops before Submit. Nothing is sent without you.', to: '/extension' },
];

const DIFFERENCES = [
  ['You press Submit', 'The extension fills the form from your profile and stops there. Nothing goes to an employer in your name without you.'],
  ['Fewer, better, first', 'Each score comes with the skills you bring and the ones they also want, so your evening goes on the ten postings worth it, while they are new.'],
  ['Every posting links to its source', 'Each one shows the employer’s own site and when we last saw it there. Roles that close there leave the feed.'],
  ['Drafts from your own resume', 'Cover letters and answers are written from your profile and the posting, and you edit them before they go anywhere.'],
  ['No ads, no selling', 'No ads, and your resume is never sold. Delete your account and everything in it goes with it.'],
] as const;

const FORMS = [
  ['Salary in the units the form asks for', 'Current and expected CTC in LPA, the way Indian forms ask, is in your profile today; other currencies are coming. Notice period, serving notice and last working day are profile fields too, and the extension fills them in.'],
  ['Work authorization and sponsorship', 'Whether you can work in a country, and whether you will need a visa, are set once in your profile and used to answer the eligibility and sponsorship questions forms ask.'],
  ['Screening questions', 'Free-text questions like “Why this role?” get a draft written from your resume and the posting, for you to edit before you submit.'],
  ['Indian and global hiring systems', 'Greenhouse, Lever, Ashby and Workday, and Indian systems like Keka and PeopleStrong. On other forms, the extension’s toolbar button or Alt+Shift+F fills the usual fields.'],
  ['Beyond software', 'Banking, consulting, sales, operations, HR and support roles sit beside the engineering ones, for new graduates and mid-career alike.'],
] as const;

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: 'Is it free?',
    a: BETA_FREE
      ? <>Yes, while we are in beta everything is free: search, your ranked list, AI evaluations, tailored resumes and cover letters, and the tracker. Afterwards, searching and the tracker stay free with a few AI credits a month; more credits come as one-time passes ({passPrices}). Passes do not renew by themselves.</>
      : <>Searching jobs, the tracker and a few AI credits a month are free. For more AI, Basic and Pro are one-time passes, not subscriptions: {passPrices}. Nothing renews by itself. See <Link to="/pricing" className={a}>pricing</Link>.</>,
  },
  {
    q: 'Where do the jobs come from?',
    a: <>From company career sites and the hiring systems they use, not from job boards or recruiting agencies. Each posting links to its source and shows when we last saw it there; roles that close there leave the feed. See <Link to="/portals" className={a}>every company we index</Link>.</>,
  },
  {
    q: 'Which countries and roles do you cover?',
    a: 'Worldwide, including remote roles. India is our deepest coverage, and we keep adding employers elsewhere. Filter by country, city, work mode and experience on any list, in tech and outside it.',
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
    q: 'How do AI credits and refunds work?',
    a: 'Each AI action spends credits: a job evaluation or a draft is 1, a tailored resume is 2. Credits come with your plan and reset every 30 days. If a pass is not for you, ask within 14 days and we refund the payment minus what you have used.',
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
        <Hero data={overview} totals={totals} />
        <Catalogue data={overview} />
        <JustAdded />
      </div>

      <Band id="what" title="What you can do" intro="Find the jobs worth your time, then apply with less typing.">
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

      <Band id="carry" title="Take it with you">
        <ul className="grid gap-4 sm:grid-cols-2">
          {[
            { icon: Bot, title: 'Search from your AI assistant', body: 'Connect CareerAgent to Claude, ChatGPT or any MCP client and ask for jobs in plain words: “remote backend roles in Bengaluru, posted this week”. Searching needs no account.', to: '/mcp', cta: 'Connect your assistant' },
            { icon: MousePointerClick, title: 'Apply where you already are', body: 'The Chrome extension fills application forms from your profile on the page you are reading, and stops before Submit. It also saves jobs from LinkedIn and Naukri.', to: '/extension', cta: 'Get the extension' },
          ].map(({ icon: Icon, title, body, to, cta }) => (
            <li key={title} className="flex flex-col rounded-lg border border-border bg-card p-6">
              <Icon aria-hidden="true" className="size-5 text-muted-foreground" />
              <h3 className="mt-3 text-lg font-medium text-foreground">{title}</h3>
              <p className="mt-1.5 flex-1 text-base leading-relaxed text-muted-foreground">{body}</p>
              <Button asChild variant="secondary" size="lg" className="mt-5 self-start"><Link to={to}>{cta}</Link></Button>
            </li>
          ))}
        </ul>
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
