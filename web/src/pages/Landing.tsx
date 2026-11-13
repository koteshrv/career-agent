import { useState, useEffect } from 'react';
import { EXTENSION_INSTALL_URL } from '../lib/extensionBridge';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import { Search, Check, X } from 'lucide-react';
import { Page } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { Bento } from '../components/landing/Bento';
import { RankingIllustration } from '../components/landing/RankingIllustration';
import { AutofillDemo } from '../components/AutofillDemo';
import { CompanyLogo } from '../components/CompanyLogo';
import { useAuth } from '../context/AuthContext';
import { fetcher, type CompaniesResponse, type CountriesResponse } from '../lib/api';
import { useOverview } from '../lib/useOverview';
import { label, type Overview } from '../lib/stats';
import { cn } from '../lib/utils';

/** The Chrome logo (its own four colours, not themed), as the extension's store listing shows it. */
function ChromeMark({ className }: { className?: string; 'aria-hidden'?: 'true' }) {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className={className}>
      <path fill="#EA4335" d="M24 4a20 20 0 0 1 17.3 10H24a10 10 0 0 0-8.7 5L6.7 14A20 20 0 0 1 24 4Z" />
      <path fill="#34A853" d="M6.7 14l8.6 5a10 10 0 0 0 0 10L6.7 34A20 20 0 0 1 6.7 14Z" />
      <path fill="#FBBC04" d="M6.7 34l8.6-5a10 10 0 0 0 8.7 5l-8.6 14.9A20 20 0 0 1 6.7 34Z" />
      <path fill="#4285F4" d="M41.3 14A20 20 0 0 1 24 44l8.7-15a10 10 0 0 0 0-10Z" />
      <circle cx="24" cy="24" r="8" fill="#fff" />
      <circle cx="24" cy="24" r="6" fill="#4285F4" />
    </svg>
  );
}

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

/** Employers whose logo actually loads: the hero's wall of names job seekers know.
 * Excludes companies whose logo 404s (TCS, Goldman Sachs, Paytm, Groww) or is blank/transparent (Airbnb). */
const WALL = [
  'Google', 'HCLTech', 'Microsoft', 'Amazon', 'Accenture', 'Flipkart', 'Stripe', 'Wipro', 'Apple', 'Razorpay', 'Deloitte',
  'Swiggy', 'Atlassian', 'Cognizant', 'Uber', 'Salesforce', 'PhonePe', 'Nvidia', 'Zoho', 'Spotify',
  'Kotak Mahindra Bank', 'Adobe', 'Databricks', 'Capgemini', 'Oracle', 'CRED', 'Visa',
  'Netflix', 'Cisco', 'IBM', 'Intel', 'LinkedIn',
];

/** The same names as one slow row: decorative, hidden from assistive tech, still when motion is reduced.
 * Only companies whose logo loads are kept; any that fail to load or are near-empty are hidden dynamically. */
function LogoRow() {
  const [showDuplicate, setShowDuplicate] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const win = window as unknown as {
      requestIdleCallback?: (f: () => void) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (win.requestIdleCallback) {
      const handle = win.requestIdleCallback(() => setShowDuplicate(true));
      return () => win.cancelIdleCallback?.(handle);
    }
    const timer = setTimeout(() => setShowDuplicate(true), 1000);
    return () => clearTimeout(timer);
  }, []);

  const handleHide = (n: string) => {
    setHidden((prev) => {
      if (prev.has(n)) return prev;
      const next = new Set(prev);
      next.add(n);
      return next;
    });
  };

  const names = WALL.filter((n) => !hidden.has(n));
  const items = showDuplicate ? [...names, ...names] : names;
  return (
    <div aria-hidden="true" className="mt-10 h-[54px] overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_12%,black_88%,transparent)]">
      <ul className="ca-drift-x flex w-max gap-3 pr-3">
        {items.map((n, i) => (
          <li key={`${n}-${i}`}>
            <CompanyLogo
              name={n}
              size={48}
              loading={i < 6 ? 'eager' : 'lazy'}
              className="size-12 rounded-xl border border-border p-1.5 shadow-sm"
              hideLetterFallback
              onError={() => handleHide(n)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A static composition of the Jobs list: sample rows with the score chip and the one reason line the real list shows. No real company or job is named. */
const SAMPLE_ROWS = [
  { title: 'Senior frontend engineer', meta: 'Example Co · Remote', score: 91, word: 'Strong match', tint: 'bg-tint-green', reason: 'Matches React, TypeScript, accessibility. Missing: GraphQL.' },
  { title: 'Full-stack developer', meta: 'Sample Labs · Bengaluru', score: 78, word: 'Good match', tint: 'bg-tint-green', reason: 'Matches Node.js, SQL, REST. Missing: Kubernetes.' },
  { title: 'Product engineer', meta: 'Demo Systems · Hybrid', score: 54, word: 'Fair match', tint: 'bg-tint-yellow', reason: 'Matches TypeScript. Missing: Go, AWS.' },
] as const;

function ProductPreview() {
  return (
    <figure className="mx-auto mt-6 max-w-[640px] text-left">
      <ul aria-label="Sample job list" className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card shadow-xs">
        {SAMPLE_ROWS.map((r) => (
          <li key={r.title} className="flex items-start gap-3 px-4 py-3">
            <span aria-hidden="true" className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-sm text-muted-foreground">{r.meta[0]}</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-3">
                <p className="truncate text-base font-medium text-foreground">{r.title}</p>
                <span className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-xs text-foreground', r.tint)}>
                  <span className="font-medium tabular-nums">{r.score}</span><span className="max-[420px]:hidden">{r.word}</span>
                </span>
              </div>
              <p className="truncate text-sm text-muted-foreground">{r.meta}</p>
              <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{r.reason}</p>
            </div>
          </li>
        ))}
      </ul>
      <figcaption className="mt-2 text-center text-xs text-muted-foreground">Sample data. With a resume, every job gets a score and a reason like these.</figcaption>
    </figure>
  );
}

/** The hero: one search box, and the biggest categories and places as one-tap searches. */
function Hero({ data, totals }: { data?: Overview; totals?: { active_jobs: number; companies: number } }) {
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
    <div className="relative mx-auto max-w-[760px] text-center">
      <p className="mb-4 flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <span className="rounded-full border border-border-strong px-2 py-0.5 text-xs font-medium text-foreground">Beta</span>
        <span>New and improving. <Link to="/report" className={a}>Send feedback</Link></span>
      </p>
      <h1 className="text-[32px] font-semibold leading-[1.08] tracking-[-0.02em] text-foreground sm:text-[48px]">Every job, straight from the company.</h1>
      <p className="mx-auto mt-4 max-w-[56ch] text-lg leading-relaxed text-muted-foreground">
        {totals ? (
          <>{totals.active_jobs.toLocaleString()} open jobs from {totals.companies.toLocaleString()} companies</>
        ) : (
          <span aria-label="Open jobs from many companies" className="inline-block h-[0.8em] w-[17ch] translate-y-[0.1em] rounded-sm bg-muted motion-safe:animate-pulse" />
        )}
        , taken from their own career sites, worldwide, remote roles included. Scored against your resume, with the skills you bring and the ones the job still wants.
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
      <p className="mt-3 text-sm text-muted-foreground">Free to search. No signup. We never submit applications for you.</p>
      <ProductPreview />
      <div className="mx-auto mt-6 flex min-h-[192px] sm:min-h-[72px] max-w-[760px] flex-wrap justify-center gap-2">
        <Link to="/jobs?workplace_type=remote" className={chip}>Remote</Link>
        {categories.length > 0 || places.length > 0 ? (
          <>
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
          </>
        ) : (
          [100, 140, 130, 110, 105, 115, 160, 120, 150, 135, 95, 105].map((w, i) => (
            <div
              key={i}
              aria-hidden="true"
              style={{ width: `${w}px` }}
              className="h-8 rounded-full border border-border/60 bg-card/60 motion-safe:animate-pulse"
            />
          ))
        )}
      </div>
      <LogoRow />
    </div>
    </div>
  );
}

/** The catalogue today, from the hourly stats snapshot. Reserves space with a skeleton until it loads. */
function Catalogue({ data }: { data?: Overview }) {
  const n = (v: number) => v.toLocaleString();
  const stats: [string, string][] = data?.jobs
    ? [
        [n(data.jobs), 'open jobs'],
        [n(data.companies), 'companies'],
        [n(data.sources), 'job platforms'],
        ...(data.added_24h ? [[`+${n(data.added_24h)}`, 'added in 24 hours'] as [string, string]] : []),
      ]
    : [['0,000,000', 'open jobs'], ['00,000', 'companies'], ['00', 'job platforms']];
  return (
    <section aria-label="Live totals" className="mx-auto mt-14 max-w-[820px] min-h-[110px]">
      <dl className="grid grid-cols-3 divide-x divide-border overflow-hidden rounded-lg border border-border bg-card" style={{ gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))` }}>
        {stats.map(([v, label]) => (
          <div key={label} className="px-3 py-5 text-center sm:py-6">
            <dd className={cn("whitespace-nowrap text-xl font-medium tabular-nums tracking-tight text-foreground min-[420px]:text-2xl sm:text-4xl", !data?.jobs && "motion-safe:animate-pulse text-transparent rounded-sm bg-muted")}>{v}</dd>
            <dt className="mt-1 text-xs text-muted-foreground sm:text-sm">{label}</dt>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-center text-xs text-muted-foreground">
        {data?.updated_at
          ? `Counted ${new Date(data.updated_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}${data.sources ? `, from ${n(data.sources)} job platforms` : ''}, straight from company career sites.`
          : 'Counted hourly, straight from company career sites.'}
      </p>
      <p className="mx-auto mt-1 max-w-[62ch] text-center text-xs text-muted-foreground">
        Searching needs no account. If you sign in and add resume text, it is stored with your account to compute matches, never sold, and deleted when you delete the account. <Link to="/privacy" className={a}>Privacy</Link>
      </p>
    </section>
  );
}

/** "178k+" from a total: the thousands, rounded down. */
const thousands = (n: number) => `${Math.floor(n / 1000)}k+`;


// The bots' column holds only what we say about them in the intro; CareerAgent's rows are the product's own claims.
const BOTS = ['Send hundreds of applications a week, in your name', 'Many are screened out unread', 'Hundreds sent, no interviews to show for it'] as const;
const OURS = [
  ['You press Submit', 'The extension fills the form and stops there. Nothing goes out in your name without you.'],
  ['Fewer, better, first', 'Scores show the skills you bring and the ones they want, so you can pick the ten worth your evening.'],
  ['Every posting has a source', 'It links to the employer’s own site, with when we last saw it. Closed roles leave the feed.'],
  ['Drafts from your resume', 'Cover letters and answers come from your profile and the posting. You edit them first.'],
  ['No ads, no selling', 'Your resume is never sold. Delete your account and everything in it goes.'],
] as const;

const FORMS = [
  ['Salary, the way the form asks', 'Current and expected pay, per year or in LPA, notice period and last working day.'],
  ['Work authorization', 'Set once, used for the eligibility and sponsorship questions.'],
  ['Screening questions', 'A draft from your resume and the posting, for you to edit.'],
  ['The hiring systems employers use', 'Greenhouse, Lever, Ashby, Workday, Keka, PeopleStrong. Any other form: the toolbar button or Alt+Shift+F.'],
  ['Beyond software', 'Banking, consulting, sales, operations, HR and support roles sit beside engineering.'],
] as const;

const RANKING = [
  [
    'Deterministic scoring across the whole index',
    'Uses the same formula as our feed estimates: skills 50%, target title 30%, experience 20%, a resume-match bonus of up to 10 points (ordering only), and seniority penalties. It is not an LLM reading each job.',
  ],
  [
    'Honest build times',
    'Free and Plus score about 5,000 of the best skill and title matches for your profile, which is fast. Pro scores every active job in scope, which takes longer. You can keep browsing while it runs.',
  ],
  [
    'Scored once, then instant',
    'The first run shows a progress bar while you browse. After that your list opens instantly, and new jobs are scored as they arrive. Editing your profile re-scores, at most once every 10 minutes.',
  ],
] as const;

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: 'Is it free?',
    a: <>Searching jobs, the tracker and a few AI credits are free. For the whole workflow with AI there are Plus and Pro 30-day passes: one-time payments, not subscriptions, so nothing renews by itself. See <Link to="/pricing" className={a}>pricing</Link>.</>,
  },
  {
    q: 'Where do the jobs come from?',
    a: <>From company career sites and the hiring systems they use, not from job boards or recruiting agencies. Each posting links to its source and shows when we last saw it there; roles that close there leave the feed. See <Link to="/companies" className={a}>every company we index</Link>.</>,
  },
  {
    q: 'Which countries and roles do you cover?',
    a: 'Worldwide, including remote roles, and we keep adding employers. Filter by country, city, work mode and experience on any list, in tech and outside it.',
  },
  {
    q: 'How does the match score work?',
    a: <>Each job gets a deterministic estimate from your skills, target roles and experience. Signed-in members get jobs scored against their profile in the background: about 5,000 of the best skill and title matches on Free and Plus, every active job in scope on Pro. For deep inspection, an AI review reads the entire job description against your resume. See our <Link to="/methodology" className={a}>methodology</Link>.</>,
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
    a: <>You can browse and search jobs without an account. Your profile, pipeline, scores and drafts are kept in your account so every device shows the same; what you write is encrypted, we never sell your data or show ads, and deleting your account deletes all of it. Up to 6,000 characters of the resume text are stored with the account profile and used only to compute the matching embedding (also sent to the embedding model provider), deletable by deleting the account. <Link to="/help/privacy-and-deleting-your-account" className={a}>Privacy and deleting your account</Link> sums it up; the <Link to="/privacy" className={a}>privacy policy</Link> lists every field and processor.</>,
  },
  {
    q: 'How do I report a problem or suggest something?',
    a: <>Use <Link to="/report" className={a}>Report a problem</Link>, also linked in the banner at the top of every page. For a posting that is closed or wrong, use the flag on the posting itself.</>,
  },
];

/** A section with its heading in a left column and the content beside it on wide screens. */
function Band({ id, tag, title, intro, panel, titleClassName, children }: { id: string; tag?: React.ReactNode; title: React.ReactNode; intro?: React.ReactNode; panel?: boolean; titleClassName?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className={cn('mx-auto mt-20 max-w-[1100px]', panel && 'rounded-2xl border border-border bg-muted/50 px-5 py-10 sm:px-12 sm:py-14')}>
      <div className="mx-auto max-w-[64ch] text-center">
        {tag && <div className="mb-3">{tag}</div>}
        <h2 id={id} className={cn('text-balance text-3xl font-semibold tracking-tight text-foreground', titleClassName)}>{title}</h2>
        {intro && <p className="mt-3 text-lg leading-relaxed text-muted-foreground">{intro}</p>}
      </div>
      <div className="mt-10 min-w-0">{children}</div>
    </section>
  );
}

/** The front door for visitors: the latest postings first, then what it costs and how it differs. Signed-in users go straight to the jobs. */
export function Landing() {
  const { session } = useAuth();
  // One source for every number on the page: the stats snapshot (the last one seen shows first, then the live one), else the index totals. No number is written in code.
  const { data: index } = useSWR<CompaniesResponse>('/v1/companies?limit=1', fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const { data: overview } = useOverview(60_000);
  const totals = overview?.jobs ? { active_jobs: overview.jobs, companies: overview.companies } : index?.totals;
  if (session) return <Navigate to="/jobs" replace />;

  return (
    <Page width="full">
      <div className="pt-2 sm:pt-8">
        <Hero data={overview} totals={totals} />
        <Catalogue data={overview} />
      </div>

      <Band id="what" title="One application for everything." intro="Find the job, tailor your resume, apply, autofill the form and track it to an offer, in one place instead of five tools and a spreadsheet.">
        <Bento jobs={totals ? `${thousands(totals.active_jobs)} postings` : 'Postings'} />
      </Band>

      <Band
        id="ranking"
        tag={
          <span className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-foreground shadow-2xs">
            <span className="rounded-full bg-tint-lavender px-2 py-0.5 text-xs font-semibold text-foreground">Matching</span>
            <span className="text-muted-foreground">Rank everything</span>
          </span>
        }
        title="Don't just see the closest 1,000 jobs. See how the best matches rank for you."
        titleClassName="text-3xl sm:text-4xl lg:text-[40px] lg:leading-[1.14]"
        intro={
          <>
            The default feed shows the closest ~1,000 jobs by search. <strong className="font-medium text-foreground">Rank everything</strong> is on every plan. Free and Plus score about 5,000 of the best skill and title matches for your profile; Pro scores every active job in scope. Everything is scored once in the background and stored, so later views are instant and new jobs are scored as they arrive. See our <Link to="/methodology" className={a}>ranking methodology</Link>.
          </>
        }
      >
        <RankingIllustration />

        <div className="mx-auto mt-10 grid max-w-[980px] gap-4 sm:grid-cols-3">
          {RANKING.map(([t, body]) => (
            <div key={t} className="rounded-xl border border-border bg-card p-5 shadow-xs">
              <h3 className="text-base font-semibold text-foreground">{t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{body}</p>
            </div>
          ))}
        </div>
        <p className="mt-6 text-center text-sm text-muted-foreground">
          See the scoring formula, wait times, and sample profile tests in our <Link to="/methodology" className={a}>ranking methodology &rarr;</Link>.
        </p>
      </Band>

      <Band id="differ" title="How we differ from auto-apply bots">
        <div className="mx-auto grid max-w-[980px] gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="rounded-xl border border-dashed border-border bg-muted/40 p-6">
            <h3 className="text-lg font-medium text-muted-foreground">Auto-apply bots</h3>
            <ul className="mt-4 grid gap-3 text-base leading-snug text-muted-foreground">
              {BOTS.map((t) => <li key={t} className="flex gap-2.5"><X aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{t}</li>)}
            </ul>
          </div>
          <div className="rounded-xl border border-border-strong bg-card p-6 shadow-sm">
            <h3 className="text-lg font-semibold text-foreground">CareerAgent</h3>
            <dl className="mt-4 grid gap-3.5">
              {OURS.map(([t, body]) => (
                <div key={t} className="flex gap-2.5">
                  <Check aria-hidden="true" className="mt-1 size-4 shrink-0 text-foreground" />
                  <div><dt className="text-base font-medium text-foreground">{t}</dt><dd className="text-base leading-snug text-muted-foreground">{body}</dd></div>
                </div>
              ))}
            </dl>
          </div>
        </div>

        <div className="mx-auto mt-6 max-w-[980px] rounded-xl border border-border bg-card p-6 sm:p-8">
          <h3 className="text-lg font-semibold text-foreground">What we never do</h3>
          <div className="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <p className="text-sm font-medium text-foreground">No auto-submitting applications without you</p>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">The extension fills the form and stops there. You review every field and press submit yourself.</p>
            </div>
            <div>
              <p className="text-sm font-medium text-foreground">No invented experience in resumes</p>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">Tailored resumes only reorder and reword your actual profile. Nothing is fabricated or added from outside your real background.</p>
            </div>
            <div>
              <p className="text-sm font-medium text-foreground">No selling your data</p>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">We never sell your resume or personal details to recruiters, third parties, or data brokers. Deleting your account deletes your data.</p>
            </div>
            <div>
              <p className="text-sm font-medium text-foreground">No subscription auto-renew</p>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">Paid passes are one-time payments for 30 days with no automatic renewal. There is nothing to cancel.</p>
            </div>
          </div>
        </div>
      </Band>

      <Band id="forms" title="Made for the forms you actually fill">
        <div className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <figure>
            <AutofillDemo />
            <figcaption className="mt-3 text-sm text-muted-foreground">Sample data. Greenhouse, Lever, Ashby and Workday forms fill automatically; other sites when you click the toolbar button.</figcaption>
          </figure>
          <dl className="divide-y divide-border border-y border-border">
            {FORMS.map(([t, body]) => (
              <div key={t} className="py-3.5">
                <dt className="text-base font-medium text-foreground">{t}</dt>
                <dd className="text-base leading-snug text-muted-foreground">{body}</dd>
              </div>
            ))}
          </dl>
        </div>
        <ul className="mt-10 grid divide-y divide-border rounded-xl border border-border bg-card">
          {[
            { icon: ChromeMark, title: 'Chrome extension', body: 'Autofills where you already are, and saves jobs from LinkedIn and other sites that block syncing.', to: EXTENSION_INSTALL_URL, cta: 'Add to Chrome', external: true },
          ].map(({ icon: Icon, title, body, to, cta, external }) => (
            <li key={title} className="flex items-start gap-3.5 p-5">
              <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-medium text-foreground">{title}</h3>
                <p className="text-base leading-snug text-muted-foreground">{body}</p>
                {external ? <a href={to} target="_blank" rel="noopener noreferrer" className={cn(a, 'mt-1.5 inline-block text-base')}>{cta}</a> : <Link to={to} className={cn(a, 'mt-1.5 inline-block text-base')}>{cta}</Link>}
              </div>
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
          <Link to="/help" className={a}>help centre</Link>. See <Link to="/companies" className={a}>every company we index</Link>, or{' '}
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
