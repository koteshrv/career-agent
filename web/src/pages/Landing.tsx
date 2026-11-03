import { useEffect, useState } from 'react';
import { EXTENSION_INSTALL_URL } from '../lib/extensionBridge';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import { Search, MousePointerClick, Pause, Play, Bot, FileText, ListChecks, Sparkles, Check, ExternalLink, Clock } from 'lucide-react';
import { Page } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { Bento } from '../components/landing/Bento';
import { AutofillDemo } from '../components/AutofillDemo';
import { CompanyLogo } from '../components/CompanyLogo';
import { primaryLocation } from '../components/JobRow';
import { useAuth } from '../context/AuthContext';
import { DEFAULT_FEED_URL, defaultFeedFetcher, fetcher, type CompaniesResponse, type CountriesResponse, type Job, type JobsResponse } from '../lib/api';
import { fetchOverview } from '../lib/statsApi';
import { label, type Overview } from '../lib/stats';
import { cn } from '../lib/utils';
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

const basic = PLANS.find((p) => p.id === 'basic')!.prices[0]; // the 149 pass, sold as Pro
const passPrices = `${formatPrice(basic)} for 30 days`;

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
/** The same names as one slow row: decorative, hidden from assistive tech, still when motion is reduced. */
function LogoRow() {
  const pair = [...WALL, ...WALL];
  return (
    <div aria-hidden="true" className="mt-10 overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_12%,black_88%,transparent)]">
      <ul className="ca-drift-x flex w-max gap-3 pr-3">
        {pair.map((n, i) => <li key={`${n}-${i}`}><CompanyLogo name={n} size={48} className="size-12 rounded-xl border border-border bg-white p-1.5 shadow-sm" /></li>)}
      </ul>
    </div>
  );
}

const BANNER_KEY = 'careeragent_mcp_banner_closed';

/** A dismissible strip above the hero: the index is searchable from AI assistants, free and without an account. */
function McpBanner() {
  const [closed, setClosed] = useState(() => { try { return localStorage.getItem(BANNER_KEY) === '1'; } catch { return false; } });
  if (closed) return null;
  const close = () => { setClosed(true); try { localStorage.setItem(BANNER_KEY, '1'); } catch { /* storage blocked: it shows again next visit */ } };
  return (
    <div className="mx-auto mb-8 flex max-w-[820px] items-center gap-3 rounded-full border border-border bg-card py-1.5 pl-4 pr-1.5 text-sm shadow-sm">
      <span className="hidden text-foreground sm:inline">Search jobs inside your AI assistant.</span>
      <span aria-hidden="true" className="flex -space-x-1.5">
        {['Anthropic', 'OpenAI', 'Cursor', 'Microsoft'].map((n) => <CompanyLogo key={n} name={n} size={22} className="size-[22px] rounded-full border border-card" />)}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">Connect over MCP: free, no account.</span>
      <Button asChild variant="primary" size="sm"><Link to="/mcp">Connect</Link></Button>
      <button type="button" onClick={close} aria-label="Dismiss" className="grid size-8 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">×</button>
    </div>
  );
}

/** The hero: one search box, and the biggest categories and places as one-tap searches. */
function Hero({ data, totals }: { data?: Overview; totals: { active_jobs: number; companies: number } }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const n = (v: number) => v.toLocaleString();
  const name = (k: string) => label(k).replace(/^It /, 'IT '); // "it_support_infra" -> "IT support infra"
  const chip = 'inline-flex h-8 items-center gap-2 rounded-full border border-border bg-card px-3 text-sm text-foreground hover:bg-muted';
  const categories = data?.by_category.slice(0, 6) ?? [];
  const { data: countryData } = useSWR<CountriesResponse>('/v1/countries', fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const places = [...(countryData?.countries ?? [])].sort((x, y) => y.count - x.count).slice(0, 6);
  return (
    <div className="relative">
    <McpBanner />
    <div className="relative mx-auto max-w-[760px] text-center">
      <h1 className="text-[32px] font-semibold leading-[1.08] tracking-[-0.02em] text-foreground sm:text-[48px]">Every job, straight from the company.</h1>
      <p className="mx-auto mt-4 max-w-[56ch] text-lg leading-relaxed text-muted-foreground">
        {totals.active_jobs.toLocaleString()} open roles from {totals.companies.toLocaleString()} employers’ own career sites, worldwide,
        remote roles included. Scored against your resume, with the skills you bring and the ones the job still wants.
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
            <Link key={c.code} to={`/jobs?country=${c.code}`} className={chip}>
              {c.name} <span className="tabular-nums text-muted-foreground">{n(c.count)}</span>
            </Link>
          ))}
          {categories.map((c) => (
            <Link key={c.key} to={`/jobs?q=${encodeURIComponent(c.key.replace(/_/g, ' '))}`} className={chip}>
              {name(c.key)} <span className="tabular-nums text-muted-foreground">{n(c.count)}</span>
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


const DIFFERENCES = [
  ['You press Submit', 'The extension fills the form from your profile and stops there. Nothing goes to an employer in your name without you.'],
  ['Fewer, better, first', 'Each score comes with the skills you bring and the ones they also want, so your evening goes on the ten postings worth it, while they are new.'],
  ['Every posting links to its source', 'Each one shows the employer’s own site and when we last saw it there. Roles that close there leave the feed.'],
  ['Drafts from your own resume', 'Cover letters and answers are written from your profile and the posting, and you edit them before they go anywhere.'],
  ['No ads, no selling', 'No ads, and your resume is never sold. Delete your account and everything in it goes with it.'],
] as const;

const FORMS = [
  ['Salary the way the form asks for it', 'Current and expected pay, per year or in LPA, plus notice period, serving notice and last working day, are profile fields the extension fills in. More currencies are coming.'],
  ['Work authorization and sponsorship', 'Whether you can work in a country, and whether you will need a visa, are set once in your profile and used to answer the eligibility and sponsorship questions forms ask.'],
  ['Screening questions', 'Free-text questions like “Why this role?” get a draft written from your resume and the posting, for you to edit before you submit.'],
  ['Works on the hiring systems employers use', 'Greenhouse, Lever, Ashby, Workday and more, including regional systems like Keka and PeopleStrong. On any other form, the toolbar button or Alt+Shift+F fills the usual fields.'],
  ['Beyond software', 'Banking, consulting, sales, operations, HR and support roles sit beside the engineering ones, for new graduates and mid-career alike.'],
] as const;

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: 'Is it free?',
    a: <>Searching jobs, the tracker and a few AI credits are free. For the whole workflow with AI there is Pro, {passPrices}: a one-time payment, not a subscription, so nothing renews by itself. See <Link to="/pricing" className={a}>pricing</Link>.</>,
  },
  {
    q: 'Where do the jobs come from?',
    a: <>From company career sites and the hiring systems they use, not from job boards or recruiting agencies. Each posting links to its source and shows when we last saw it there; roles that close there leave the feed. See <Link to="/portals" className={a}>every company we index</Link>.</>,
  },
  {
    q: 'Which countries and roles do you cover?',
    a: 'Worldwide, including remote roles, and we keep adding employers. Filter by country, city, work mode and experience on any list, in tech and outside it.',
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
    a: 'Each AI action spends credits: a job evaluation or a draft is 1, a tailored resume is 2. Credits come with your plan and reset every 30 days. The pass is not refundable once used, so try the free credits first.',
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
function Band({ id, title, intro, panel, children }: { id: string; title: string; intro?: React.ReactNode; panel?: boolean; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className={cn('mx-auto mt-20 max-w-[1100px]', panel && 'rounded-2xl border border-border bg-muted/50 px-5 py-10 sm:px-12 sm:py-14')}>
      <div className="mx-auto max-w-[60ch] text-center">
        <h2 id={id} className="text-balance text-3xl font-semibold tracking-tight text-foreground">{title}</h2>
        {intro && <p className="mt-3 text-lg leading-relaxed text-muted-foreground">{intro}</p>}
      </div>
      <div className="mt-10 min-w-0">{children}</div>
    </section>
  );
}

function Points({ items, left }: { items: readonly (readonly [string, string])[]; left?: boolean }) {
  return (
    <dl className={left ? 'grid gap-3' : 'flex flex-wrap justify-center gap-4 text-center'}>
      {items.map(([t, body]) => (
        <div key={t} className={left ? 'rounded-lg border border-border bg-card p-5' : 'w-full rounded-lg border border-border bg-card p-6 shadow-sm sm:w-[calc(50%-0.75rem)] lg:w-[calc(33.333%-1rem)]'}>
          <dt className="text-lg font-medium text-foreground">{t}</dt>
          <dd className={cn('mt-1.5 max-w-[60ch] text-base leading-relaxed text-muted-foreground', !left && 'mx-auto')}>{body}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One flow: the five jobs of a search, all in this one app. Every step is a feature that exists today. */
const FLOW = [
  { icon: Search, title: 'Find', body: 'Jobs read from employers’ own career sites, each scored against your resume.', to: '/jobs' },
  { icon: FileText, title: 'Tailor', body: 'A resume, cover letter and cold email written for each job from your own profile.', to: '/pricing' },
  { icon: MousePointerClick, title: 'Apply', body: 'Every posting opens on the employer’s site. You press Submit, always.', to: '/jobs' },
  { icon: Sparkles, title: 'Autofill', body: 'The Chrome extension fills the form from your profile and answers screening questions.', to: '/extension' },
  { icon: ListChecks, title: 'Track', body: 'Every application in one pipeline, with follow-up reminders, on every device.', to: '/pipeline' },
] as const;

const row = 'flex items-center justify-between gap-3 rounded-md border border-border bg-background px-3 py-2.5 text-sm';
const tick = <Check aria-hidden="true" className="size-4 shrink-0 text-success" />;

/** What the one example job looks like at each stage. Illustrative content, labelled as an example in the card. */
function Stage({ step }: { step: number }) {
  if (step === 0) return (
    <div className="grid gap-2">
      <div className={row}><span className="text-muted-foreground">Match with your resume</span><span className="font-medium text-foreground">Strong</span></div>
      <div className={row}><span className="text-muted-foreground">Skills in common</span><span className="font-medium text-foreground">Java, Spring, SQL</span></div>
      <div className={row}><span className="text-muted-foreground">Location</span><span className="font-medium text-foreground">Pune, India</span></div>
      <div className={row}><span className="text-muted-foreground">Found on</span><span className="font-medium text-foreground">the employer’s own career site</span></div>
      <div className={row}><span className="text-muted-foreground">Looks like a real, open role</span>{tick}</div>
    </div>
  );
  if (step === 1) return (
    <div className="grid gap-2">
      {['Resume, tailored to this job', 'Cover letter', 'Cold email to the recruiter', 'PDF ready to upload'].map((t) => <div key={t} className={row}><span className="text-foreground">{t}</span>{tick}</div>)}
    </div>
  );
  if (step === 2) return (
    <div className="grid gap-3">
      <div className={row}><span className="text-muted-foreground">Opens on</span><span className="inline-flex items-center gap-1.5 font-medium text-foreground">the employer’s site <ExternalLink aria-hidden="true" className="size-3.5" /></span></div>
      <div className={row}><span className="text-muted-foreground">Your resume and letter</span><span className="text-foreground">ready to attach</span></div>
      <p className="px-1 text-sm leading-relaxed text-muted-foreground">Nothing is sent for you. You read the form and you press Submit.</p>
    </div>
  );
  if (step === 3) return (
    <div className="grid gap-2">
      {[['Full name', 'filled'], ['Email', 'filled'], ['Notice period', 'filled'], ['Expected salary', 'filled'], ['Why do you want this role?', 'drafted for you to review']].map(([k, v]) => (
        <div key={k} className={row}><span className="text-muted-foreground">{k}</span><span className="inline-flex items-center gap-1.5 text-foreground">{v}{tick}</span></div>
      ))}
    </div>
  );
  return (
    <div className="grid gap-3">
      <ol className="grid grid-cols-4 gap-1.5 text-center text-xs">
        {['Saved', 'Applied', 'Interview', 'Offer'].map((s, i) => (
          <li key={s} className={cn('rounded-md border px-1 py-2', i === 1 ? 'border-foreground bg-foreground font-medium text-background' : 'border-border text-muted-foreground')}>{s}</li>
        ))}
      </ol>
      <div className={row}><span className="inline-flex items-center gap-2 text-foreground"><Clock aria-hidden="true" className="size-4" />Follow up if you hear nothing</span><span className="text-muted-foreground">in 7 days</span></div>
    </div>
  );
}

/** The product in one line and one flow, right after the hero and its numbers. One example job moves through all five stages. */
function OnePlace() {
  const [step, setStep] = useState(0);
  const cur = FLOW[step];
  return (
    <section aria-labelledby="one" className="mx-auto mt-20 max-w-[1100px]">
      <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)] lg:gap-16">
        <div>
          <h2 id="one" className="text-balance text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">One application for everything.</h2>
          <p className="mt-3 max-w-[48ch] text-lg leading-relaxed text-muted-foreground">
            Find the job, tailor your resume, apply, autofill the form and track it to an offer, in one place instead of five tools and a spreadsheet.
          </p>
          <ol className="mt-8 grid gap-1">
            {FLOW.map(({ icon: Icon, title, body }, i) => (
              <li key={title}>
                <button
                  type="button"
                  onClick={() => setStep(i)}
                  onMouseEnter={() => setStep(i)}
                  aria-current={i === step ? 'step' : undefined}
                  className={cn('flex w-full gap-4 rounded-lg border p-4 text-left transition-colors', i === step ? 'border-border-strong bg-card' : 'border-transparent hover:bg-card/60')}
                >
                  <Icon aria-hidden="true" className={cn('mt-0.5 size-5 shrink-0', i === step ? 'text-foreground' : 'text-muted-foreground')} />
                  <span className="min-w-0">
                    <span className={cn('block text-base font-medium', i === step ? 'text-foreground' : 'text-muted-foreground')}>{title}</span>
                    {i === step && <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">{body}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </div>
        <div className="lg:sticky lg:top-24">
          <div className="rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-6">
            <div className="flex items-center gap-3">
              <CompanyLogo name="Bajaj Finserv" size={40} className="shrink-0 rounded-md" />
              <div className="min-w-0">
                <p className="truncate text-base font-medium text-foreground">Software Engineer</p>
                <p className="truncate text-sm text-muted-foreground">Bajaj Finserv · Pune</p>
              </div>
            </div>
            <div className="mt-4 flex gap-1" aria-hidden="true">
              {FLOW.map((f, i) => <span key={f.title} className={cn('h-1 flex-1 rounded-full', i <= step ? 'bg-foreground' : 'bg-border')} />)}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">Step {step + 1} of 5: {cur.title}</p>
            <div className="mt-4 min-h-[16rem]" aria-live="polite"><Stage step={step} /></div>
            <div className="mt-4 flex items-center justify-between gap-3 border-t border-border pt-3 text-xs text-muted-foreground">
              <span>Example job, to show the flow.</span>
              <Link to={cur.to} className={a}>{cur.title === 'Track' ? 'Open the pipeline' : cur.title === 'Autofill' ? 'Get the extension' : 'See how'}</Link>
            </div>
          </div>
        </div>
      </div>
      <p className="mt-10 text-center text-base text-muted-foreground">
        Finding, applying, tracking and autofill are free. <Link to="/pricing" className={a}>Pro</Link> ({passPrices}) adds the AI for tailoring and scoring.
      </p>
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
        <Hero data={overview} totals={totals} />
        <Catalogue data={overview} />
        <OnePlace />
        <JustAdded />
      </div>

      <Band id="what" title="What you can do" intro="Find the jobs worth your time, then apply with less typing.">
        <Bento jobs={thousands(totals.active_jobs)} />
      </Band>

      <Band
        panel
        id="differ"
        title="How we differ from auto-apply bots"
        intro="Auto-apply tools send hundreds of applications a week in your name. Many are screened out unread, and people report hundreds sent with no interviews to show for it."
      >
        <Points items={DIFFERENCES} />
      </Band>

      <Band id="forms" title="Made for the forms you actually fill">
        <div className="grid gap-x-10 gap-y-8 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Points items={FORMS} left />
          <figure className="self-start">
            <AutofillDemo />
            <figcaption className="mt-3 text-sm text-muted-foreground">
              Sample data. The extension fills Greenhouse, Lever, Ashby and Workday forms, and
              other sites when you click its toolbar button. It stops there: you check the form and click Submit.
            </figcaption>
          </figure>
        </div>
      </Band>

      <Band panel id="carry" title="Take it with you">
        <ul className="grid gap-4 sm:grid-cols-2">
          {[
            { icon: Bot, title: 'Search from your AI assistant', body: 'Connect CareerAgent to Claude, ChatGPT or any MCP client and ask for jobs in plain words: “remote backend roles in Europe, posted this week”. Searching needs no account.', to: '/mcp', cta: 'Connect your assistant' },
            { icon: MousePointerClick, title: 'Apply where you already are', body: 'The Chrome extension fills application forms from your profile on the page you are reading, and stops before Submit. It also saves jobs from LinkedIn and other sites that block syncing.', to: EXTENSION_INSTALL_URL, cta: 'Add to Chrome', external: true },
          ].map(({ icon: Icon, title, body, to, cta, external }) => (
            <li key={title} className="flex flex-col items-center rounded-lg border border-border bg-card p-6 text-center">
              <Icon aria-hidden="true" className="size-5 text-muted-foreground" />
              <h3 className="mt-3 text-lg font-medium text-foreground">{title}</h3>
              <p className="mt-1.5 flex-1 text-base leading-relaxed text-muted-foreground">{body}</p>
              <Button asChild variant="secondary" size="lg" className="mt-5">{external ? <a href={to} target="_blank" rel="noopener noreferrer">{cta}</a> : <Link to={to}>{cta}</Link>}</Button>
            </li>
          ))}
        </ul>
      </Band>

      <Band id="faq" title="Questions">
        <div className="mx-auto max-w-[760px] divide-y divide-border border-y border-border">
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
        <p className="mt-6 text-center text-base text-muted-foreground">
          Questions are answered in the{' '}
          <Link to="/help" className={a}>help centre</Link>. See <Link to="/portals" className={a}>every company we index</Link>, or{' '}
          <Link to="/about" className={a}>where the jobs come from</Link>.
        </p>
      </Band>

      <section aria-labelledby="start" className="mx-auto mt-20 mb-8 flex max-w-[1100px] flex-col items-center gap-5 rounded-2xl border border-border-strong bg-card px-6 py-14 text-center shadow-sm">
        <h2 id="start" className="text-3xl font-semibold tracking-tight text-foreground">Start with your resume.</h2>
        <div className="flex flex-wrap justify-center gap-3">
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
