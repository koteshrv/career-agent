import { Link, Navigate } from 'react-router-dom';
import { ArrowRight, Check, X } from 'lucide-react';
import { Page } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { useAuth } from '../context/AuthContext';
import { formatPrice, planById, priceFor } from '../lib/saas/plans';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';
const SELF_HOST_URL = 'https://github.com/koteshrv/career-agent';
const pro = planById('pro');
const monthly = formatPrice(priceFor(pro, 'INR', 'month')!);
const yearly = formatPrice(priceFor(pro, 'INR', 'year')!);

// Static on purpose: the live count needs the bot check, and this page must stay instant and crawlable.
// ponytail: bump by hand when the index grows past the next round number.
const COMPANY_COUNT = '1,600+';
const INDIA_ATS = 'Darwinbox, Keka, Zoho Recruit, PeopleStrong, RippleHire, TurboHire and Zwayam';

const STEPS = [
  ['Upload your resume', 'Your browser reads the file and fills in your profile: headline, skills, the roles you want. The file itself is never uploaded.'],
  ['Set your preferences', 'Target roles, locations, words to exclude and the minimum match score worth your time.'],
  ['Get alerts', 'As new postings arrive, your account scores them against your profile. Opt in to a daily email of the best ones, or get Telegram alerts when you self-host.'],
] as const;

const PROOF = [
  [`${COMPANY_COUNT} career sites`, 'Read every hour, straight from each employer’s own hiring system: Greenhouse, Lever, Ashby, Workday and dozens more. No job-board reposts, no recruiter spam.'],
  ['Indian hiring systems too', `Not just the global ATSs: ${INDIA_ATS}, plus company portals and government recruitment.`],
  ['Duplicates and evergreens filtered', 'Every posting is fingerprinted, so a role listed twice shows once, and “always hiring” reposts that never close don’t pass as new. Closed roles drop out within a day.'],
] as const;

const WONT = [
  'Apply to jobs for you, or message employers in your name.',
  'Sell, rent or share your resume or profile. Ever.',
  'Show ads or follow you around the web.',
];

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: 'Is it really free?',
    a: <>Browsing, filters, your application pipeline and follow-ups are free, with no account and no card. Pro adds the AI features (match scores, drafts, resume import) for {monthly} a month.</>,
  },
  {
    q: 'What happens to my data?',
    a: <>Without an account, everything stays in your browser. With one, we store your email, your matching profile (headline, skills, roles, locations, exclusions), the match scores we compute and your billing records. AI runs on Google Gemini’s paid tier in the US. The <Link to="/privacy" className={a}>privacy policy</Link> lists every field, every processor and how long each is kept.</>,
  },
  {
    q: 'Is my resume uploaded?',
    a: 'No. Your browser extracts the text; only that text goes with the one AI request that reads it, and it isn’t kept afterwards. The file never leaves your device.',
  },
  {
    q: 'Can I delete everything?',
    a: <>Yes. Deleting your account from Account is immediate and removes your profile, scores and history; only invoices are kept, because tax law requires it. Browser data is erased from <Link to="/settings#data" className={a}>Settings</Link>.</>,
  },
  {
    q: 'Who is it for?',
    a: 'Anyone 18 or older looking for work, especially in India: the index reads Indian applicant systems most job sites skip.',
  },
  {
    q: 'Can I run it myself?',
    a: <>Yes. <a className={a} href={SELF_HOST_URL} target="_blank" rel="noreferrer">CareerAgent is open source</a>: run it on your own machine with your own AI key, and your resume, scores and drafts never leave it.</>,
  },
];

function Cta({ className }: { className?: string }) {
  return (
    <Button asChild variant="primary" size="lg" className={className}>
      <Link to="/jobs">
        Browse jobs <ArrowRight aria-hidden="true" />
      </Link>
    </Button>
  );
}

/** The front door for visitors: what CareerAgent does, why to trust it, what it costs. Signed-in users go straight to the jobs. */
export function Landing() {
  const { session } = useAuth();
  if (session) return <Navigate to="/jobs" replace />;

  return (
    <Page width="wide">
      <div className="mx-auto max-w-[960px]">
        <section aria-labelledby="hero" className="pt-4 sm:pt-12">
          <h1 id="hero" className="max-w-[22ch] text-[32px] font-semibold leading-[1.1] tracking-tight text-foreground sm:text-5xl">
            Jobs from {COMPANY_COUNT} company career sites, scored against your resume.
          </h1>
          <p className="mt-4 max-w-[56ch] text-lg leading-relaxed text-muted-foreground">
            Straight from employers’ own hiring systems, refreshed every hour, with the best matches sent to you. Alerts by
            email, or on Telegram when you self-host.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-3">
            <Cta />
            <span className="text-sm text-muted-foreground">Free to browse. No account needed.</span>
          </div>
        </section>

        <section aria-labelledby="how" className="mt-16 sm:mt-24">
          <h2 id="how" className="text-xl font-semibold text-foreground">How it works</h2>
          <ol className="mt-5 grid gap-4 sm:grid-cols-3">
            {STEPS.map(([title, body], i) => (
              <li key={title} className="rounded-md border border-border bg-card p-5">
                <span aria-hidden="true" className="flex size-7 items-center justify-center rounded-full border border-border-strong text-sm tabular-nums text-foreground">{i + 1}</span>
                <h3 className="mt-3 text-base font-medium text-foreground">{title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="proof" className="mt-16">
          <h2 id="proof" className="text-xl font-semibold text-foreground">Why the list is worth reading</h2>
          <dl className="mt-5 grid gap-x-8 gap-y-6 sm:grid-cols-3">
            {PROOF.map(([title, body]) => (
              <div key={title}>
                <dt className="text-base font-medium text-foreground">{title}</dt>
                <dd className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{body}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-5 text-sm text-muted-foreground">
            See <Link to="/portals" className={a}>every company we index</Link>, or <Link to="/about" className={a}>how the index is built</Link>.
          </p>
        </section>

        <section aria-labelledby="wont" className="mt-16 rounded-md border border-border bg-card p-5 sm:p-6">
          <h2 id="wont" className="text-xl font-semibold text-foreground">What we won’t do</h2>
          <ul className="mt-4 space-y-2.5 text-sm">
            {WONT.map((w) => (
              <li key={w} className="flex gap-2.5 text-foreground">
                <X aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
                {w}
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="price" className="mt-16">
          <h2 id="price" className="text-xl font-semibold text-foreground">Pricing</h2>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="rounded-md border border-border bg-card p-5">
              <h3 className="text-base font-medium text-foreground">Free</h3>
              <p className="mt-2 text-3xl font-semibold tabular-nums text-foreground">₹0</p>
              <p className="mt-2 text-sm text-muted-foreground">Search every indexed job, filters, saved searches, your pipeline and follow-ups. No account needed.</p>
            </div>
            <div className="rounded-md border border-primary bg-card p-5">
              <h3 className="text-base font-medium text-foreground">Pro</h3>
              <p className="mt-2 text-3xl font-semibold tabular-nums text-foreground">
                {monthly}<span className="text-base font-normal text-muted-foreground"> / month</span>
              </p>
              <p className="mt-1 text-sm text-muted-foreground">or {yearly} a year. 7-day full refund.</p>
              <ul className="mt-3 space-y-1.5 text-sm text-foreground">
                {['Everything in Free', `${pro.credits} AI credits a month`, 'Match scores, cover letters and answers', 'Fill your profile from your resume'].map((f) => (
                  <li key={f} className="flex gap-2"><Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />{f}</li>
                ))}
              </ul>
            </div>
          </div>
          <p className="mt-4 text-sm text-muted-foreground">
            Full comparison on the <Link to="/pricing" className={a}>pricing page</Link>.
          </p>
        </section>

        <section aria-labelledby="selfhost" className="mt-16">
          <h2 id="selfhost" className="text-xl font-semibold text-foreground">Prefer to run it yourself?</h2>
          <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
            CareerAgent is open source under the MIT license. The{' '}
            <a className={a} href={SELF_HOST_URL} target="_blank" rel="noreferrer">self-hosted version on GitHub</a>{' '}
            runs on your own machine with your own AI key, sends alerts to Telegram, and keeps your resume, scores and
            drafts there. Nothing reaches our servers.
          </p>
        </section>

        <section aria-labelledby="faq" className="mt-16">
          <h2 id="faq" className="text-xl font-semibold text-foreground">Questions</h2>
          <div className="mt-4 divide-y divide-border rounded-md border border-border bg-card">
            {FAQ.map((f) => (
              <details key={f.q} className="group px-5 py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-base font-medium text-foreground [&::-webkit-details-marker]:hidden">
                  {f.q}
                  <span aria-hidden="true" className="text-muted-foreground transition-transform group-open:rotate-45">+</span>
                </summary>
                <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section aria-labelledby="start" className="mt-16 mb-4 flex flex-col items-start gap-4 border-t border-border pt-10 sm:flex-row sm:items-center sm:justify-between">
          <h2 id="start" className="text-xl font-semibold text-foreground">See what’s open right now.</h2>
          <Cta />
        </section>
      </div>
    </Page>
  );
}
