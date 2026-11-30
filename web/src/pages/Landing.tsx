import { useEffect, useRef, useState } from 'react';
import { EXTENSION_INSTALL_URL } from '../lib/extensionBridge';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Search, Check, X, Gift, Play, Star, Scale, Container, KeyRound, PackageOpen } from 'lucide-react';
import { pendingRefLink, pendingRefOffer } from '../lib/referralLink';
import { Page } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { Bento } from '../components/landing/Bento';
import { RankingIllustration } from '../components/landing/RankingIllustration';
import { AutofillDemo } from '../components/AutofillDemo';
import { CompanyLogo } from '../components/CompanyLogo';
import { useAuth } from '../context/AuthContext';
import { countryName } from '../lib/countries';
import { useOverview } from '../lib/useOverview';
import { label, type Overview } from '../lib/stats';
import { extractSectorLandingStats } from '../lib/sectorApi';
import { cn, fmtBig } from '../lib/utils';
import { FRONT_DOOR } from '../components/SiteFooter';
import { GithubMark, useStarCount } from '../components/GithubLink';

/** Known Indian city names (lowercase) used to surface Indian cities first from overview.by_city without extra API calls. */
const INDIA_CITIES = new Set([
  'bengaluru', 'bangalore', 'hyderabad', 'secunderabad', 'mumbai', 'navi mumbai', 'thane',
  'pune', 'chennai', 'kolkata', 'delhi', 'new delhi', 'gurugram', 'gurgaon', 'noida',
  'greater noida', 'ghaziabad', 'faridabad', 'ahmedabad', 'gandhinagar', 'jaipur', 'lucknow',
  'kanpur', 'indore', 'bhopal', 'nagpur', 'nashik', 'surat', 'vadodara', 'coimbatore',
  'madurai', 'kochi', 'thiruvananthapuram', 'trivandrum', 'kozhikode', 'mysuru', 'mysore',
  'mangaluru', 'mangalore', 'visakhapatnam', 'vijayawada', 'bhubaneswar', 'patna', 'ranchi',
  'jamshedpur', 'guwahati', 'chandigarh', 'mohali', 'dehradun', 'ludhiana', 'raipur',
  'goa', 'panaji', 'puducherry', 'tiruchirappalli', 'hosur', 'jodhpur', 'udaipur',
]);

/** The official Chrome logo (public/chrome.svg, from Wikimedia Commons), as the extension's store listing shows it. */
function ChromeMark({ className }: { className?: string; 'aria-hidden'?: 'true' }) {
  return <img src="/chrome.svg" alt="" aria-hidden="true" className={className} />;
}

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

/** Employers whose logo actually loads: the hero's wall of names job seekers know.
 * Excludes companies whose logo 404s (TCS, Goldman Sachs, Paytm, Groww) or is blank/transparent (Airbnb). */
const WALL = [
  'Google', 'Microsoft', 'Amazon', 'Accenture', 'Flipkart', 'Stripe', 'Apple', 'Razorpay', 'Deloitte', 'Atlassian', 'Uber', 'Spotify',
];

/** The same names as one slow row: decorative, hidden from assistive tech, still when motion is reduced.
 * Only companies whose logo loads are kept; any that fail to load or are near-empty are hidden dynamically. */
function LogoRow() {
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());

  const handleHide = (n: string) => {
    setHidden((prev) => {
      if (prev.has(n)) return prev;
      const next = new Set(prev);
      next.add(n);
      return next;
    });
  };

  const names = WALL.filter((n) => !hidden.has(n));
  const items = [...names, ...names]; // 12 distinct logos twice for the loop; same URLs, so the browser requests each once
  return (
    <div aria-hidden="true" className="mt-10 h-[54px] overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_12%,black_88%,transparent)]">
      <ul className="ca-drift-x flex w-max gap-3 pr-3">
        {items.map((n, i) => (
          <li key={`${n}-${i}`}>
            <CompanyLogo
              name={n}
              size={48}
              loading="eager"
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

/** The hero: resume upload CTA, one search box, and quick-search chips (India and its cities first, then other countries). */
function Hero({ data, totals }: { data?: Overview; totals?: { active_jobs: number; companies: number } }) {
  const navigate = useNavigate();
  const { stars, count } = useStarCount();
  const [q, setQ] = useState('');
  const n = (v: number) => v.toLocaleString('en-IN');
  const name = (k: string) => label(k).replace(/^It /, 'IT '); // "it_support_infra" -> "IT support infra"
  const chip = 'relative hit inline-flex h-8 items-center gap-2 rounded-full border border-border bg-card px-3 text-sm text-foreground hover:bg-muted';
  const categories = data?.by_category.slice(0, 6) ?? [];
  const sectorStats = extractSectorLandingStats(data);
  const showGov = sectorStats.government !== undefined && sectorStats.government >= 1000;
  const showBanking = sectorStats.banking !== undefined && sectorStats.banking > 0;
  // From the public stats snapshot: no bot check, so the first paint never sends a visitor to /verify.
  const countriesSorted = [...(data?.by_country ?? [])].sort((x, y) => y.count - x.count);
  const indiaPlace = countriesSorted.find((c) => c.key.toUpperCase() === 'IN');
  const otherPlaces = countriesSorted
    .filter((c) => c.key.toUpperCase() !== 'IN')
    .slice(0, indiaPlace ? 5 : 6)
    .map((c) => ({ code: c.key, name: countryName(c.key), count: c.count }));
  const indianCities = [...(data?.by_city ?? [])]
    .filter((c) => INDIA_CITIES.has(c.key.toLowerCase()) && c.count > 0)
    .sort((x, y) => y.count - x.count)
    .slice(0, 5);
  const hasLoadedChips = Boolean(indiaPlace || indianCities.length > 0 || otherPlaces.length > 0 || categories.length > 0 || showGov || showBanking);

  return (
    <div className="relative">
    <div className="relative mx-auto max-w-[760px] text-center">
      <p className="mb-4 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <span className="rounded-full border border-border-strong px-2 py-0.5 text-xs font-medium text-foreground">Open source</span>
        <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">Beta</span>
        <span>New and improving. <Link to="/report" className={a}>Send feedback</Link></span>
      </p>
      <h1 className="text-balance text-[32px] font-semibold leading-[1.08] tracking-[-0.02em] text-foreground sm:text-[48px]">Every job, straight from the company.</h1>
      <p className="mx-auto mt-4 max-w-[52ch] text-xl leading-relaxed text-foreground">
        Open source job search that puts your data and control first.
      </p>
      <p className="mx-auto mt-3 max-w-[56ch] text-base leading-relaxed text-muted-foreground">
        {totals ? (
          <>{n(totals.active_jobs)} open jobs from {n(totals.companies)} company career sites worldwide, remote included. </>
        ) : (
          <>
            <span aria-label="Open jobs from company career sites" className="inline-block h-[0.8em] w-[17ch] translate-y-[0.1em] rounded-sm bg-muted motion-safe:animate-pulse" />
            {' worldwide, remote included. '}
          </>
        )}
        Scored against your resume, with the skills you bring and the ones each role still wants.
      </p>
      <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
        <Button asChild variant="primary" size="lg" className="h-auto min-h-11 px-6 py-2.5">
          <Link to="/signin?next=%2Fjobs">Get started</Link>
        </Button>
        <Button asChild variant="secondary" size="lg" className="h-auto min-h-11 px-6 py-2.5">
          <a href="/docs/quickstart">Self-host it free</a>
        </Button>
        <a
          href={FRONT_DOOR}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={count ? `View on GitHub, ${stars?.toLocaleString('en-US')} stars` : 'View on GitHub'}
          className="relative hit inline-flex h-11 items-center gap-2 rounded-lg border border-border-strong bg-card px-4 text-base text-foreground hover:bg-muted"
        >
          <GithubMark className="size-5 shrink-0" />
          <span>View on GitHub</span>
          {count && (
            <span aria-hidden="true" className="inline-flex items-center gap-1 border-l border-border pl-2 text-sm tabular-nums text-muted-foreground">
              <Star className="size-3.5" />{count}
            </span>
          )}
        </a>
      </div>
      <a
        href={FRONT_DOOR}
        target="_blank"
        rel="noopener noreferrer"
        className="mx-auto mt-5 flex w-fit max-w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-left hover:bg-muted"
      >
        <GithubMark className="size-8 shrink-0 text-foreground" />
        <span className="min-w-0">
          <span className="block text-base font-medium text-foreground">Open source on GitHub</span>
          <span className="block text-sm text-muted-foreground">{count ? `${count} stars. ` : ''}AGPL-3.0 and MIT. Read the code, run it, change it.</span>
        </span>
      </a>
      <p className="mt-3 text-sm text-muted-foreground">
        Not sure which? <a href="#open-source" className={a}>Compare the hosted site and self-hosting</a>.
      </p>
      <form
        role="search"
        action="/jobs"
        onSubmit={(e) => { e.preventDefault(); navigate(q.trim() ? `/jobs?q=${encodeURIComponent(q.trim())}` : '/jobs'); }}
        className="mx-auto mt-5 flex max-w-[640px] gap-2 rounded-lg border border-border-strong bg-card p-2 shadow-sm"
      >
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">Search jobs</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search" name="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title, skill or company" autoComplete="off"
            className="h-12 w-full rounded-sm bg-transparent pl-11 pr-3 text-lg text-foreground placeholder:text-muted-foreground/80 focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
        </label>
        <Button type="submit" variant="secondary" size="lg" className="h-12 shrink-0 px-5 sm:px-6">Search</Button>
      </form>
      <p className="mt-3 text-sm text-muted-foreground">Free to search. No signup. We never submit applications for you.</p>
      <ProductPreview />
      <div className="mx-auto mt-6 flex min-h-[192px] sm:min-h-[72px] max-w-[760px] flex-wrap justify-center gap-2">
        {hasLoadedChips ? (
          <>
            {indiaPlace && (
              <Link key={indiaPlace.key} to={`/jobs?country=${indiaPlace.key}`} className={chip}>
                {countryName(indiaPlace.key)} <span className="tabular-nums text-muted-foreground">{n(indiaPlace.count)}</span>
              </Link>
            )}
            {indianCities.map((c) => (
              <Link key={c.key} to={`/jobs?cities=${encodeURIComponent(c.key)}`} className={chip}>
                {c.key} <span className="tabular-nums text-muted-foreground">{n(c.count)}</span>
              </Link>
            ))}
            {showBanking && sectorStats.banking !== undefined && (
              <Link to="/jobs?sector=banking" className={chip}>
                Banking jobs <span className="tabular-nums text-muted-foreground">{n(sectorStats.banking)}</span>
              </Link>
            )}
            {showGov && sectorStats.government !== undefined && (
              <Link to="/jobs?sector=government" className={chip}>
                Government jobs <span className="tabular-nums text-muted-foreground">{n(sectorStats.government)}</span>
              </Link>
            )}
            <Link to="/jobs?workplace_type=remote" className={chip}>Remote</Link>
            {otherPlaces.map((c) => (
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
          <>
            <Link to="/jobs?workplace_type=remote" className={chip}>Remote</Link>
            {[100, 140, 130, 110, 105, 115, 160, 120, 150, 135, 95, 105].map((w, i) => (
              <div
                key={i}
                aria-hidden="true"
                style={{ width: `${w}px` }}
                className="h-8 rounded-full border border-border/60 bg-card/60 motion-safe:animate-pulse"
              />
            ))}
          </>
        )}
      </div>
      <LogoRow />
    </div>
    </div>
  );
}

/** The promise in four lines, under the hero. */
function DataStrip() {
  const points: [React.ComponentType<{ className?: string; 'aria-hidden'?: 'true' }>, string, string][] = [
    [Scale, 'Open source', 'AGPL-3.0 for the API, web app and crawler; MIT for the extension and tooling.'],
    [Container, 'Self-host in one command', 'docker compose up runs the whole stack on your machine.'],
    [KeyRound, 'Bring your own AI', 'Use your own API key, a local model, or the AI CLI you already pay for.'],
    [PackageOpen, 'No lock-in', 'Export your account data any time.'],
  ];
  return (
    <section aria-labelledby="data-rules" className="mx-auto mt-14 max-w-[1100px]">
      <h2 id="data-rules" className="text-center text-2xl font-semibold tracking-tight text-foreground">Your data, your rules.</h2>
      <ul className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {points.map(([Icon, t, d]) => (
          <li key={t} className="rounded-xl border border-border bg-card p-4">
            <Icon aria-hidden="true" className="size-5 text-muted-foreground" />
            <h3 className="mt-2 text-base font-medium text-foreground">{t}</h3>
            <p className="mt-1 text-sm leading-snug text-muted-foreground">{d}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The catalogue today, from the hourly stats snapshot. Reserves space with a skeleton until it loads. */
function Catalogue({ data }: { data?: Overview }) {
  const n = (v: number) => v.toLocaleString('en-IN');
  const stats: [string, string][] = data?.jobs
    ? [
        [n(data.jobs), 'open jobs'],
        [n(data.companies), 'companies'],
        [n(data.sources), 'job platforms'],
        ...(data.added_24h ? [[`+${n(data.added_24h)}`, 'added in 24 hours'] as [string, string]] : []),
        ...(data.closed_24h ? [[`-${n(data.closed_24h)}`, 'closed in 24 hours'] as [string, string]] : []),
      ]
    : [['0,000,000', 'open jobs'], ['00,000', 'companies'], ['00', 'job platforms']];
  return (
    <section aria-label="Live totals" className={cn('mx-auto mt-14 min-h-[110px]', stats.length === 5 ? 'max-w-[980px]' : 'max-w-[820px]')}>
      <dl className={cn('grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border', stats.length === 5 ? 'sm:grid-cols-5' : stats.length === 4 ? 'sm:grid-cols-4' : 'sm:grid-cols-3')}>
        {stats.map(([v, label]) => (
          <div key={label} className={cn('flex flex-col-reverse bg-card px-3 py-5 text-center sm:py-6', stats.length === 5 && 'last:col-span-2 sm:last:col-span-1')}>
            <dt className="mt-1 text-xs text-muted-foreground sm:text-sm">{label}</dt>
            <dd className={cn("whitespace-nowrap text-2xl font-medium tabular-nums tracking-tight text-foreground sm:text-3xl", stats.length === 5 ? "lg:text-3xl" : "lg:text-4xl", !data?.jobs && "motion-safe:animate-pulse text-transparent rounded-sm bg-muted")}>{v}</dd>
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
  ['Most careers pages', 'Open the extension or press Alt+Shift+F on an application form to fill it from your profile. It works on the common hiring sites, and any other form is read the same way.'],
  ['Save from anywhere', 'One click adds a job from LinkedIn, Naukri or any careers page to your pipeline.'],
] as const;

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: 'Is it free?',
    a: <>Searching jobs, the tracker and a few AI credits are free. For the whole workflow with AI there is the Pro pass, ₹149 for 30 days: a one-time payment, not a subscription, so nothing renews by itself. See <Link to="/pricing" className={a}>pricing</Link>.</>,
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
    a: <>Each job gets a deterministic estimate from your skills, target roles and experience. Signed-in members get jobs scored against their profile in the background: the best 1,000 skill and title matches on Free, every job in your location on Pro. For deep inspection, an AI review reads the entire job description against your resume. See our <Link to="/methodology" className={a}>methodology</Link>.</>,
  },
  {
    q: 'Can I run it myself?',
    a: <>Yes. The whole product is open source: one <code className="font-mono text-sm">docker compose up</code> runs the API, web app, crawler and extension on your machine, free, with your own AI. See <a href="#open-source" className={a}>cloud or self-hosted</a>, or the <a href="/docs/quickstart" className={a}>self-hosting guide</a>.</>,
  },
  {
    q: 'Does it apply to jobs for me?',
    a: 'No. The browser extension fills the application form from your profile and stops there. You check it and press Submit yourself, so nothing goes to an employer in your name without you.',
  },
  {
    q: 'How do AI credits and refunds work?',
    a: 'Each AI action spends credits: a job evaluation or a draft is half a credit, a tailored resume is 3 (asking the AI for changes to that draft is included), a resume import is half a credit and an extension answer a quarter. Credits come with your plan and reset every 30 days. The pass is not refundable once used, so try the free credits first.',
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

const VIDEO_ID = 'blxmloTgNaQ';
/**
 * The product video: a thumbnail until it scrolls half into view, then the player starts muted (browsers allow autoplay
 * only without sound; YouTube's own button unmutes). Visitors who never reach it load no YouTube player (about 1 MB of
 * scripts); with reduced motion it waits for a click, which plays with sound.
 */
function ProductVideo() {
  const [play, setPlay] = useState<false | 'muted' | 'sound'>(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || play || typeof IntersectionObserver === 'undefined' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) setPlay('muted'); }, { threshold: 0.5 });
    io.observe(el);
    return () => io.disconnect();
  }, [play]);
  return (
    <div ref={box} className="relative mx-auto aspect-video w-full max-w-[880px] overflow-hidden rounded-xl border border-border bg-muted shadow-sm">
      {play ? (
        <iframe
          className="absolute inset-0 size-full"
          src={`https://www.youtube-nocookie.com/embed/${VIDEO_ID}?autoplay=1&rel=0&modestbranding=1&playsinline=1${play === 'muted' ? '&mute=1' : ''}`}
          title="CareerAgent in 70 seconds"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
        />
      ) : (
        <button type="button" onClick={() => setPlay('sound')} className="group absolute inset-0 size-full" aria-label="Play the CareerAgent video (70 seconds)">
          <img src={`https://i.ytimg.com/vi/${VIDEO_ID}/maxresdefault.jpg`} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
          <span className="absolute bottom-3 right-3 inline-flex items-center gap-2 rounded-full bg-foreground/90 py-2 pl-3 pr-4 text-sm font-medium text-background shadow-lg transition-transform group-hover:scale-105 group-focus-visible:ring-2 group-focus-visible:ring-ring sm:bottom-5 sm:right-5 sm:text-base">
            <Play className="size-4 fill-current sm:size-5" aria-hidden="true" />
            Watch · 1:09
          </span>
        </button>
      )}
    </div>
  );
}

/** The front door for visitors: the latest postings first, then what it costs and how it differs. Signed-in users go straight to the jobs. */
/** An owner pass link (/r/<code>) lands here: what it offers, and a way in that redeems it after sign-in. */
function InviteBanner() {
  const [offer] = useState(pendingRefOffer);
  const [code] = useState(pendingRefLink);
  if (!offer || !code) return null;
  return (
    <div className="sticky top-2 z-20 mx-auto mb-6 flex max-w-[760px] items-center gap-3 rounded-lg border border-border-strong bg-card px-4 py-3.5">
      <Gift className="size-5 shrink-0 text-primary-text" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-base font-medium text-foreground">
          {offer.friend ? `A friend invited you: ${offer.credits} free AI credits` : `${offer.days} days of full AI access, free`}
        </p>
        <p className="mt-0.5 text-sm text-muted-foreground">Create an account and it starts right away. No card needed.</p>
      </div>
      <Button size="sm" asChild><Link to={`/signin?next=${encodeURIComponent(`/invite/${code}`)}`}>Claim it</Link></Button>
    </div>
  );
}

export function Landing() {
  const { session } = useAuth();
  // One source for every number on the page: the stats snapshot (the last one seen shows first, then the live one). No number is written in code, and nothing here needs the bot check.
  const { data: overview } = useOverview(60_000);
  const totals = overview?.jobs ? { active_jobs: overview.jobs, companies: overview.companies } : undefined;
  if (session) return <Navigate to="/jobs" replace />;

  return (
    <Page width="full" className="pt-3 sm:pt-4">
      <InviteBanner />
      <div>
        <Hero data={overview} totals={totals} />
        <DataStrip />
        <Catalogue data={overview} />
      </div>

      <Band id="open-source" title="Use the cloud, or run it yourself." intro="CareerAgent is open source: the API, web app, crawler and extension are all public. Pick the hosted site and skip the setup, or run the same code on your own computer. Your export from either one is yours to keep.">
        <div className="mx-auto grid max-w-[900px] gap-4 md:grid-cols-2">
          <section aria-label="careeragent.fyi (hosted)" className="flex flex-col rounded-xl border border-border bg-card p-6">
            <h3 className="text-lg font-medium text-foreground">careeragent.fyi</h3>
            <p className="text-sm text-muted-foreground">Hosted by us. Sign in and start.</p>
            <ul className="mt-4 space-y-2 text-base leading-snug text-foreground">
              {[
                'No setup: nothing to install or keep running',
                'The shared index of company career pages, crawled for you',
                'AI included, paid for with credits',
                'Telegram alerts for new matches (Pro)',
                'Free tier, plus one paid plan, Pro, a one-time 30-day pass',
              ].map((t) => <li key={t} className="flex gap-2"><Check aria-hidden="true" className="mt-1 size-4 shrink-0 text-success" />{t}</li>)}
            </ul>
            <p className="mt-4 text-sm text-muted-foreground">You need: an email address.</p>
            <p className="mt-auto flex flex-wrap gap-x-5 gap-y-1 pt-4 text-base">
              <Link to="/jobs" className={a}>Browse jobs</Link>
              <Link to="/pricing" className={a}>Pricing</Link>
            </p>
          </section>
          <section aria-label="Self-hosted" className="flex flex-col rounded-xl border border-border-strong bg-card p-6">
            <h3 className="text-lg font-medium text-foreground">Self-hosted <span className="ml-1 rounded-full border border-border px-2 py-0.5 align-middle text-xs font-normal text-muted-foreground">Free</span></h3>
            <p className="text-sm text-muted-foreground">Everything, on your machine, from the public repo.</p>
            <ul className="mt-4 space-y-2 text-base leading-snug text-foreground">
              {[
                'Free, with no account and no sign-in',
                'Your data never leaves your machine',
                'Your own AI: an API key, a local model, or the AI CLI subscription you already have',
                'You choose which company boards to crawl, and you run the updates',
              ].map((t) => <li key={t} className="flex gap-2"><Check aria-hidden="true" className="mt-1 size-4 shrink-0 text-success" />{t}</li>)}
            </ul>
            <p className="mt-4 text-sm text-muted-foreground">You need: Docker and about 5 GB of disk.</p>
            <pre className="mt-3 whitespace-pre-wrap break-all rounded-lg bg-muted px-4 py-3 font-mono text-[13px] leading-relaxed text-foreground"><code>git clone {FRONT_DOOR}.git
cd career-agent && docker compose up -d</code></pre>
            <p className="mt-3 text-sm text-muted-foreground">Then open localhost:8080. AGPL-3.0 (API, web app, crawler) and MIT (extension, bridge, tooling).</p>
            <p className="mt-auto flex flex-wrap gap-x-5 gap-y-1 pt-4 text-base">
              <a href={FRONT_DOOR} target="_blank" rel="noopener noreferrer" className={a}>View on GitHub</a>
              <a href="/docs/quickstart" className={a}>Self-hosting guide</a>
            </p>
          </section>
        </div>
      </Band>

      <Band id="video" title="See it in 70 seconds." intro="From a ranked list to a filled application form, then tracked to an offer.">
        <ProductVideo />
      </Band>

      <Band id="what" title="One application for everything." intro="CareerAgent is a job search app: find the job, tailor your resume, apply, autofill the form and track it to an offer, in one place instead of five tools and a spreadsheet.">
        <Bento jobs={totals ? `${fmtBig(totals.active_jobs)} postings` : 'Postings'} />
      </Band>

      <Band
        id="ranking"
        tag={
          <span className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-foreground shadow-2xs">
            <span className="rounded-full bg-tint-lavender px-2 py-0.5 text-xs font-semibold text-foreground">Matching</span>
            <span className="text-muted-foreground">Rank everything</span>
          </span>
        }
        title="See how well each job fits you."
        titleClassName="text-3xl sm:text-4xl lg:text-[40px] lg:leading-[1.14]"
        intro={
          <>
            Add your resume and every job gets a score and a reason. Your best matches come first.
          </>
        }
      >
        <RankingIllustration />

        <p className="mx-auto mt-6 max-w-[680px] text-center text-sm text-muted-foreground">
          Ranking runs once in the background, then new jobs are added as they arrive. See <Link to="/methodology" className={a}>how ranking works</Link>.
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
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">The Pro pass is a one-time payment for 30 days with no automatic renewal. There is nothing to cancel.</p>
            </div>
          </div>
        </div>
      </Band>

      <Band id="forms" title="Made for the forms you actually fill">
        <div className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <figure>
            <AutofillDemo />
            <figcaption className="mt-3 text-sm text-muted-foreground">Sample data. Open the extension or press Alt+Shift+F on a form to autofill it.</figcaption>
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

      <Band id="faq" title="Questions" titleClassName="max-sm:text-left">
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
