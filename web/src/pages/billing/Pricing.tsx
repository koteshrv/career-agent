import { useEffect, useState } from 'react';
import { Check, FileText, Gift, Mail, MessageSquareText, Receipt, Send, ShieldCheck, Sparkles, Target, X, type LucideIcon } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { Page, PageHeader, Section } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { SegmentedControl } from '../../components/ui/segmented';
import { useAuth } from '../../context/AuthContext';
import { SOLD_PLAN, USD_BILLING_ENABLED, billableCurrency, formatPrice } from '../../lib/saas/plans';
import { usePlanCredits, usePricing } from '../../lib/saas/hooks';
import { credits as creditCount, isPaidPlan } from '../../lib/saas/limits';
import type { Currency, Pricing, PricingTier } from '../../lib/saas/types';
import { detectCountryFromIP, getInitialCurrency, savePreferredCurrency } from '../../lib/geoPricing';
import { BETA_FREE } from '../../lib/beta';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: 'Is Free really free?',
    a: 'Yes. Search, filters, the pipeline, follow-ups, your profile, extension autofill are free with no card and no time limit, kept in your account on every device. Free also gets a few AI credits each month to try the AI; Plus adds 200 credits and Pro adds 400.',
  },
  {
    q: 'What do Plus and Pro include?',
    a: 'Plus is a 30-day pass with 200 AI credits, on top of everything in Free (search, ranking of your best 5,000 matches, the pipeline and extension autofill): match scores and fit summaries, cover letters, answers, outreach and referral request drafts, tailored resumes and reading your resume into your profile. Pro gives 400 AI credits, ranking of every job in your location with no cap, deep AI reviews of postings against your resume, instant Telegram alerts for new job matches, followed companies and saved-search alerts, checked every couple of minutes, plus higher daily ranking limits. Following up to 10 companies and 5 search alerts, with a count of new jobs, is free on every plan. Credits reset when your next pass starts; they do not roll over.',
  },
  {
    q: 'Does it renew? Can I get a refund?',
    a: <>Passes are one payment with no auto-renew, so there is nothing to cancel: your plan runs to the end of the period you paid for, then moves to Free, and nothing is deleted. No refunds once the pass is used; a payment taken twice by mistake is always refunded. Every payment comes with a receipt by email. The price is as shown at checkout. No GST is charged. <Link to="/help/billing-and-refunds" className={a}>Billing and refunds</Link> has the details.</>,
  },
  {
    q: 'What if I run out of AI credits?',
    a: <>AI features pause until your credits reset, or you can get a paid pass (Plus or Pro) if you are on Free, or upgrade from Plus to Pro. Everything that does not use AI keeps working. See <Link to="/help/ai-credits" className={a}>AI credits and limits</Link>.</>,
  },
];

/** One job search, start to finish: how many of each action. Costs come from GET /v1/pricing; only the counts are ours. */
const EXAMPLE: { key: string; count: number; noun: [string, string] }[] = [
  { key: 'score', count: 40, noun: ['match score', 'match scores'] },
  { key: 'tailor', count: 5, noun: ['tailored resume', 'tailored resumes'] },
  { key: 'draft', count: 5, noun: ['cover letter', 'cover letters'] },
  { key: 'answer', count: 30, noun: ['extension answer', 'extension answers'] },
];

const unit = (c: number) => `${creditCount(c)} ${c <= 1 ? 'credit' : 'credits'}`;
const inr = (amount: number) => formatPrice({ amount, currency: 'INR', interval: 'month' });

/** What Pro adds, each with its own accent so the list scans by colour as well as by word. */
const PRO_FEATURES: { icon: LucideIcon; tint: string; title: string; body: string }[] = [
  { icon: Sparkles, tint: 'bg-tint-yellow', title: 'AI review', body: 'Deep evaluation of full job descriptions against your resume with qualification fit breakdown.' },
  { icon: Target, tint: 'bg-tint-green', title: 'Match scores and fit summaries', body: 'See how a posting fits your resume before you spend time on it.' },
  { icon: FileText, tint: 'bg-tint-lavender', title: 'Tailored resumes', body: 'A resume rewritten for each job you pick, from your own experience.' },
  { icon: Mail, tint: 'bg-tint-pink', title: 'Cover letters, referrals, answers and outreach', body: 'Cover letters, cold emails, referral requests and extension answers, grounded in your profile.' },
  { icon: Send, tint: 'bg-tint-blue', title: 'Instant Telegram alerts', body: 'A message when a new job matches your profile. Matches are checked every couple of minutes.' },
];

/** Accent per action; an action the API adds later falls back to the sparkle. */
const ACTION_LOOK: Record<string, { icon: LucideIcon; tint: string; dot: string }> = {
  score: { icon: Target, tint: 'bg-tint-green', dot: 'bg-dot-green' },
  tailor: { icon: FileText, tint: 'bg-tint-lavender', dot: 'bg-dot-lavender' },
  draft: { icon: Mail, tint: 'bg-tint-pink', dot: 'bg-dot-pink' },
  answer: { icon: MessageSquareText, tint: 'bg-tint-blue', dot: 'bg-dot-blue' },
};
const lookFor = (key: string) => ACTION_LOOK[key] ?? { icon: Sparkles, tint: 'bg-tint-yellow', dot: 'bg-dot-yellow' };

const Tick = () => <Check aria-hidden="true" strokeWidth={2.25} className="size-4 shrink-0 text-success" />;
const No = () => <><X aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /><span className="sr-only">Not included</span></>;

/** The price, as the API states it. With no answer from the API it shows no number: checkout shows what is charged. */
function PriceBlock({ pricing: p, loading, days }: { pricing?: Pricing; loading: boolean; days: number }) {
  if (!p) {
    return (
      <div className="mt-5">
        <p role={loading ? 'status' : undefined} className="text-2xl font-semibold tracking-tight text-foreground">{loading ? 'Loading the price' : 'Price shown at checkout'}</p>
        <p className="mt-1 text-sm text-muted-foreground">{loading ? '' : 'We could not load the price just now. Checkout shows exactly what you pay before you pay it.'}</p>
      </div>
    );
  }
  const early = p.early;
  const hasOffer = early?.active;
  const listPrice = p.list ?? p.price ?? 249;
  const price = p.price ?? 249;
  return (
    <div className="mt-5">
      {hasOffer && <p className="text-sm font-medium text-foreground">Launch offer</p>}
      <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-6xl font-semibold tracking-tight tabular-nums text-foreground">{inr(price)}</span>
        {hasOffer && listPrice > price && (
          <>
            <s className="text-xl tabular-nums text-muted-foreground"><span className="sr-only">List price </span>{inr(listPrice)}</s>
            <span className="text-sm tabular-nums text-foreground">Save {inr(listPrice - price)}</span>
          </>
        )}
        <span className="basis-full text-sm text-muted-foreground sm:basis-auto">once, for {days} days</span>
      </p>
      {hasOffer && (
        <p className="mt-3 text-sm text-foreground">Launch offer, then {inr(listPrice)}.</p>
      )}
    </div>
  );
}

interface TierCardProps {
  tier: PricingTier;
  days: number;
  currency: Currency;
  sessionExists: boolean;
  isCurrent: boolean;
  canUpgrade: boolean;
  onPro: boolean;
}

function TierCard({ tier, days, currency, sessionExists, isCurrent, canUpgrade, onPro }: TierCardProps) {
  const hasOffer = tier.offer?.active;
  const hasDiscount = hasOffer && tier.list > tier.price;
  const checkoutLink = `/checkout?plan=${tier.id}&interval=month&currency=${currency}`;
  const to = sessionExists ? checkoutLink : `/signin?next=${encodeURIComponent(checkoutLink)}`;
  const isPlus = tier.id === 'plus';

  return (
    <section aria-label={tier.name} className={`flex flex-1 flex-col rounded-md bg-card p-6 sm:p-8 ${isPlus ? 'border border-border' : 'border-2 border-dot-lavender'}`}>
      <div className="flex items-center gap-2 flex-wrap">
        <h2 className="text-lg font-semibold text-foreground">{tier.name}</h2>
        <span className="rounded-full bg-tint-lavender px-2 py-0.5 text-xs font-medium text-foreground">One pass, no subscription</span>
        {hasOffer && <span className="rounded-full bg-tint-yellow px-2 py-0.5 text-xs font-medium text-foreground">Offer</span>}
        {isCurrent && <span className="rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success">Current plan</span>}
      </div>

      <div className="mt-5">
        {hasOffer && <p className="text-sm font-medium text-foreground">Launch offer</p>}
        <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-6xl font-semibold tracking-tight tabular-nums text-foreground">{inr(tier.price)}</span>
          {hasDiscount && (
            <>
              <s className="text-xl tabular-nums text-muted-foreground"><span className="sr-only">List price </span>{inr(tier.list)}</s>
              <span className="text-sm tabular-nums text-foreground">Save {inr(tier.list - tier.price)}</span>
            </>
          )}
          <span className="basis-full text-sm text-muted-foreground sm:basis-auto">once, for {days} days</span>
        </p>
        {hasOffer && (
          <p className="mt-3 text-sm text-foreground">Launch offer, then {inr(tier.list)}.</p>
        )}
      </div>

      <p className="mt-3 text-sm text-muted-foreground">
        <span className="text-foreground">{tier.credits.toLocaleString('en-IN')} AI credits</span>, on top of everything in Free. No auto-renew, so there is nothing to cancel;
        after {days} days you are back on Free and nothing is deleted.
      </p>

      <div className="mt-6">
        {isCurrent || (isPlus && onPro) ? (
          <Button asChild className="w-full sm:w-auto"><Link to="/account/billing">Manage billing</Link></Button>
        ) : canUpgrade ? (
          <Button asChild variant="primary" size="lg" className="w-full sm:w-auto"><Link to={to}>Upgrade to Pro</Link></Button>
        ) : (
          <Button asChild variant="primary" size="lg" className="w-full sm:w-auto"><Link to={to}>{sessionExists ? `Get ${tier.name}` : `Sign in to get ${tier.name}`}</Link></Button>
        )}
      </div>

      <ul className="mt-6 space-y-3 border-t border-border pt-5 text-sm" aria-label={`What ${tier.name} includes`}>
        <li className="flex items-center gap-2 text-foreground font-medium">
          <Tick /> Everything in Free
        </li>
        <li className="flex items-center gap-2 text-foreground">
          <Tick /> {tier.credits.toLocaleString('en-IN')} AI credits a month
        </li>
        <li className="flex items-center gap-2 text-foreground font-medium">
          <Tick /> {isPlus ? 'Rank your best 5,000 matches' : 'Rank every job in your location, no cap'}
        </li>
        <li className="flex items-center gap-2 text-foreground">
          <Tick /> Match scores and fit summaries
        </li>
        <li className="flex items-center gap-2 text-foreground">
          <Tick /> Cover letters, referral requests and outreach drafts
        </li>
        <li className="flex items-center gap-2 text-foreground">
          <Tick /> Tailored resumes and resume import
        </li>
        <li className="flex items-center gap-2 text-foreground">
          <Tick /> Application answers in extension
        </li>
        {tier.instant_alerts ? (
          <li className="flex items-center gap-2 text-foreground font-medium">
            <Tick /> Instant alerts on new job matches
          </li>
        ) : (
          <li className="flex items-center gap-2 text-muted-foreground">
            <No /> No instant alerts
          </li>
        )}
      </ul>

      <ul className="mt-6 space-y-2 border-t border-border pt-5 text-sm text-muted-foreground">
        <li className="flex gap-2"><ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />Paid securely through Razorpay (UPI, cards, netbanking). We never see or store your card.</li>
        <li className="flex gap-2"><Receipt aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-dot-blue" />The price is the whole amount, and every payment comes with a receipt.</li>
      </ul>
    </section>
  );
}

/** Free, Plus and Pro tiers in INR. Browsable without signing in. */
function PricingPlans() {
  const [searchParams] = useSearchParams();
  const reason = searchParams.get('reason');
  const { session } = useAuth();
  const pricing = usePricing();
  const p = pricing.data;
  const planCredits = usePlanCredits();
  const [currency, setCurrency] = useState<Currency>(() => billableCurrency(getInitialCurrency().currency));
  const [currencyPicked, setCurrencyPicked] = useState(false);

  // Refine the timezone guess with the IP lookup, unless the visitor already picked one.
  useEffect(() => {
    if (currencyPicked || !USD_BILLING_ENABLED) return;
    let live = true;
    void detectCountryFromIP().then((r) => { if (live && r) setCurrency(r.currency); });
    return () => { live = false; };
  }, [currencyPicked]);

  const pickCurrency = (c: Currency) => { setCurrencyPicked(true); setCurrency(c); savePreferredCurrency(c); };

  const currentPlan = session?.subscription?.plan ?? null;
  const onPro = currentPlan === 'basic' || currentPlan === 'pro';
  const onPlus = currentPlan === 'plus';
  const onFree = !isPaidPlan(currentPlan);

  const checkoutLink = `/checkout?plan=${SOLD_PLAN}&interval=month&currency=${currency}`;
  const to = session ? checkoutLink : `/signin?next=${encodeURIComponent(checkoutLink)}`;
  const n = (v: number) => v.toLocaleString('en-IN');
  const days = p?.validity_days ?? 30;

  const plusTier = p?.tiers?.find((t) => t.id === 'plus');
  const proTier = p?.tiers?.find((t) => t.id === 'pro');
  const hasTiers = Boolean(plusTier && proTier);

  const total = proTier?.credits ?? p?.credits ?? planCredits.pro;
  const cost = (key: string) => p?.per_action.find((x) => x.key === key)?.credits;
  const ledger = EXAMPLE.flatMap((e) => { const c = cost(e.key); return c === undefined ? [] : [{ ...e, c, sum: c * e.count }]; });
  const spent = ledger.reduce((t, r) => t + r.sum, 0);

  const compare: [string, React.ReactNode, React.ReactNode, React.ReactNode][] = [
    ['Search and filter every indexed job', <Tick key="f-search" />, <Tick key="p-search" />, <Tick key="pr-search" />],
    ['Pipeline and follow-up reminders on every device', <Tick key="f-pipe" />, <Tick key="p-pipe" />, <Tick key="pr-pipe" />],
    ['Autofill in the browser extension', <Tick key="f-auto" />, <Tick key="p-auto" />, <Tick key="pr-auto" />],
    ['Ranking depth (scored once, stored, instant after)', 'Your best 5,000 matches', 'Your best 5,000 matches', 'Every job in your location, no cap'],
    ['AI credits', `${n(planCredits.free)} a month`, `${n(plusTier ? plusTier.credits : planCredits.plus)} for ${days} days`, `${n(total)} for ${days} days`],
    ['Match scores, tailored resumes, drafts and answers', 'Only what your credits cover', 'Across all your credits', 'Across all your credits'],
    ['Instant Telegram alerts for new matches, checked every couple of minutes', <No key="f-alert" />, <No key="p-alert" />, <Tick key="pr-alert" />],
  ];

  return (
    <Page width="wide" className="space-y-12">
      <header className="max-w-3xl">
        <p className="inline-flex items-center gap-1.5 rounded-full bg-tint-lavender px-2.5 py-1 text-sm font-medium text-foreground"><Sparkles aria-hidden="true" className="size-3.5" />Pricing</p>
        <h1 className="mt-2 text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">One application for everything.</h1>
        <p className="mt-4 max-w-prose text-base text-muted-foreground">
          Find the job, score your fit, tailor the resume, draft the letter, fill the form and track what happens next, in one place.
          Searching, tracking and autofill are free. AI is paid for by credits, and paid passes are one payment with no subscription.
        </p>
      </header>

      {reason && (
        <div role="status" className="rounded-md border border-border bg-card px-4 py-3 text-sm text-foreground">
          {reason}
        </div>
      )}

      {hasTiers && plusTier && proTier ? (
        <div className="grid gap-6 lg:grid-cols-3" id="plans">
          {/* Free Card */}
          <section aria-label="Free" className="flex flex-1 flex-col rounded-md border border-border bg-card p-6 sm:p-8">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg font-semibold text-foreground">Free</h2>
              <span className="rounded-full bg-tint-blue px-2 py-0.5 text-xs font-medium text-foreground">Free forever</span>
              {session && onFree && <span className="rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success">Current plan</span>}
            </div>

            <div className="mt-5">
              <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-6xl font-semibold tracking-tight tabular-nums text-foreground">₹0</span>
                <span className="basis-full text-sm text-muted-foreground sm:basis-auto">free forever, no card needed</span>
              </p>
            </div>

            <p className="mt-3 text-sm text-muted-foreground">
              Everything that does not use AI, free forever, plus <span className="text-foreground">{n(planCredits.free)} AI credits</span> every month to try match scores and drafts.
            </p>

            <div className="mt-6">
              {session ? (
                <Button asChild variant="secondary" className="w-full sm:w-auto"><Link to="/jobs">Search jobs</Link></Button>
              ) : (
                <Button asChild variant="primary" size="lg" className="w-full sm:w-auto"><Link to="/signin">Create a free account</Link></Button>
              )}
            </div>

            <ul className="mt-6 space-y-3 border-t border-border pt-5 text-sm" aria-label="What Free includes">
              <li className="flex items-center gap-2 text-foreground font-medium">
                <Tick /> Search every indexed job
              </li>
              <li className="flex items-center gap-2 text-foreground">
                <Tick /> Filters for role, keywords, location and remote work
              </li>
              <li className="flex items-center gap-2 text-foreground">
                <Tick /> Application pipeline and follow-up reminders
              </li>
              <li className="flex items-center gap-2 text-foreground">
                <Tick /> Profile and one-click autofill in the extension
              </li>
              <li className="flex items-center gap-2 text-foreground">
                <Tick /> {n(planCredits.free)} AI credits a month
              </li>
              <li className="flex items-center gap-2 text-foreground">
                <Tick /> Rank your best 5,000 matches
              </li>
              <li className="flex items-center gap-2 text-muted-foreground">
                <No /> No instant alerts
              </li>
            </ul>

            <ul className="mt-6 space-y-2 border-t border-border pt-5 text-sm text-muted-foreground">
              <li className="flex gap-2"><ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />No credit card required to start. Keep your data on every device.</li>
            </ul>
          </section>

          {/* Plus Card */}
          <TierCard
            tier={plusTier}
            days={days}
            currency={currency}
            sessionExists={Boolean(session)}
            isCurrent={onPlus}
            canUpgrade={false}
            onPro={onPro}
          />

          {/* Pro Card */}
          <TierCard
            tier={proTier}
            days={days}
            currency={currency}
            sessionExists={Boolean(session)}
            isCurrent={onPro}
            canUpgrade={onPlus}
            onPro={onPro}
          />
        </div>
      ) : (
        /* Fallback for older API shape without tiers */
        <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <div className="flex flex-col gap-6">
            <section aria-label="Pro" className="flex flex-1 flex-col rounded-md border-2 border-dot-lavender bg-card p-6 sm:p-8">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold text-foreground">Pro</h2>
                <span className="rounded-full bg-tint-lavender px-2 py-0.5 text-xs font-medium text-foreground">One pass, no subscription</span>
                {onPro && <span className="rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success">Current plan</span>}
              </div>
              <PriceBlock pricing={p} loading={pricing.isLoading} days={days} />
              <p className="mt-3 text-sm text-muted-foreground">
                <span className="text-foreground">{n(total)} AI credits</span>, on top of everything in Free. No auto-renew, so there is nothing to cancel;
                after {days} days you are back on Free and nothing is deleted.
              </p>
              <div className="mt-6">
                {onPro ? (
                  <Button asChild className="w-full sm:w-auto"><Link to="/account/billing">Manage billing</Link></Button>
                ) : (
                  <Button asChild variant="primary" size="lg" className="w-full sm:w-auto"><Link to={to}>{session ? 'Get Pro' : 'Sign in to get Pro'}</Link></Button>
                )}
              </div>
              <ul className="mt-6 space-y-3 border-t border-border pt-5" aria-label="What Pro adds">
                {PRO_FEATURES.map(({ icon: Icon, tint, title, body }) => (
                  <li key={title} className="flex gap-3">
                    <span aria-hidden="true" className={`grid size-8 shrink-0 place-items-center rounded-sm text-foreground ${tint}`}><Icon className="size-4" /></span>
                    <span className="text-sm"><span className="block font-medium text-foreground">{title}</span><span className="block text-muted-foreground">{body}</span></span>
                  </li>
                ))}
              </ul>
              <ul className="mt-6 space-y-2 border-t border-border pt-5 text-sm text-muted-foreground">
                <li className="flex gap-2"><ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />Paid securely through Razorpay (UPI, cards, netbanking). We never see or store your card.</li>
                <li className="flex gap-2"><Receipt aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-dot-blue" />The price is the whole amount, and every payment comes with a receipt.</li>
              </ul>
            </section>
          </div>

          <section aria-labelledby="credits" className="flex flex-col rounded-md border border-border bg-card p-6 sm:p-8">
            <h2 id="credits" className="text-lg font-semibold text-foreground">What {n(total)} credits buy</h2>
            <p className="mt-1 text-sm text-muted-foreground">One pool for every AI action. A failed request spends nothing.</p>
            {p ? (
              <ul className="mt-3 divide-y divide-border">
                {p.per_action.filter((x) => x.key !== 'score_bulk').map((x) => {
                  const { icon: Icon, tint } = lookFor(x.key);
                  return (
                    <li key={x.key} className="flex items-center gap-3 py-3.5">
                      <span aria-hidden="true" className={`grid size-10 shrink-0 place-items-center rounded-sm text-foreground ${tint}`}><Icon className="size-5" /></span>
                      <span className="min-w-0 flex-1 text-sm">
                        <span className="block font-medium text-foreground">{x.label}</span>
                        <span className="block text-muted-foreground">{x.description}</span>
                      </span>
                      <span className="shrink-0 text-right tabular-nums">
                        <span className="block text-2xl font-semibold leading-none text-foreground">{n(Math.floor(total / x.credits + 1e-9))}</span>
                        <span className="mt-1 block text-xs text-muted-foreground">{unit(x.credits)} each</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p role={pricing.isLoading ? 'status' : undefined} className="mt-4 text-sm text-muted-foreground">
                {pricing.isLoading ? 'Loading the credit costs.' : 'The credit costs could not be loaded right now.'} <Link to="/help/ai-credits" className={a}>AI credits and limits</Link> lists them.
              </p>
            )}
            <p className="text-xs text-muted-foreground">Each count is if you spend every credit on that one thing; in practice you mix. <Link to="/help/ai-credits" className={a}>AI credits and limits</Link></p>

            {p && ledger.length > 0 && (
              <div className="mt-6 rounded-sm border border-border bg-muted/40 p-4 sm:p-5" role="group" aria-labelledby="example">
                <h3 id="example" className="text-base font-semibold text-foreground">Example: one whole job search</h3>
                <p className="mt-1 flex items-baseline gap-2 text-sm text-muted-foreground">
                  <span className="text-3xl font-semibold tabular-nums leading-none text-foreground">{creditCount(spent)}</span>
                  credits of {n(total)}, and {creditCount(Math.max(0, total - spent))} still yours.
                </p>
                <div className="mt-3 flex h-4 gap-px overflow-hidden rounded-full bg-border" role="img" aria-label={`Example only: ${ledger.map((r) => `${r.count} ${r.noun[r.count === 1 ? 0 : 1]}`).join(', ')} use ${creditCount(spent)} of ${n(total)} credits, ${creditCount(Math.max(0, total - spent))} left`}>
                  {ledger.map((r) => <span key={r.key} className={`h-full ${lookFor(r.key).dot}`} style={{ width: `${(r.sum / total) * 100}%`, minWidth: 4 }} />)}
                </div>
                <ul className="mt-3 grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-2">
                  {ledger.map((r) => (
                    <li key={r.key} className="flex items-center gap-2 text-foreground">
                      <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${lookFor(r.key).dot}`} />
                      <span className="min-w-0">{r.count} {r.noun[r.count === 1 ? 0 : 1]} <span className="tabular-nums text-muted-foreground">({creditCount(r.sum)})</span></span>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-xs text-muted-foreground">An example at the costs above, not a limit on how you spend them. Searching, filtering, tracking and autofill cost nothing.</p>
              </div>
            )}

            <div className="mt-auto flex flex-col gap-4 border-t border-border pt-6 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm">
                {p ? <><span className="block text-3xl font-semibold tabular-nums leading-none text-foreground">{inr(p.price ?? 249)}</span><span className="mt-1 block text-muted-foreground">once, for {days} days{p.early?.active ? `. Launch offer, then ${inr(p.list ?? 299)}.` : '.'}</span></> : <span className="text-muted-foreground">Checkout shows the price before you pay.</span>}
              </p>
              {onPro ? (
                <Button asChild className="w-full sm:w-auto"><Link to="/account/billing">Manage billing</Link></Button>
              ) : (
                <Button asChild variant="primary" size="lg" className="w-full sm:w-auto"><Link to={to}>{session ? 'Get Pro' : 'Sign in to get Pro'}</Link></Button>
              )}
            </div>
          </section>
        </div>
      )}

      {/* Credits Breakdown Section */}
      {hasTiers && (
        <section aria-labelledby="credits" className="rounded-md border border-border bg-card p-6 sm:p-8">
          <h2 id="credits" className="text-lg font-semibold text-foreground">What {n(total)} credits buy</h2>
          <p className="mt-1 text-sm text-muted-foreground">One pool for every AI action. A failed request spends nothing.</p>
          {p ? (
            <ul className="mt-3 divide-y divide-border">
              {p.per_action.filter((x) => x.key !== 'score_bulk').map((x) => {
                const { icon: Icon, tint } = lookFor(x.key);
                return (
                  <li key={x.key} className="flex items-center gap-3 py-3.5">
                    <span aria-hidden="true" className={`grid size-10 shrink-0 place-items-center rounded-sm text-foreground ${tint}`}><Icon className="size-5" /></span>
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="block font-medium text-foreground">{x.label}</span>
                      <span className="block text-muted-foreground">{x.description}</span>
                    </span>
                    <span className="shrink-0 text-right tabular-nums">
                      <span className="block text-2xl font-semibold leading-none text-foreground">{n(Math.floor(total / x.credits + 1e-9))}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">{unit(x.credits)} each</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p role={pricing.isLoading ? 'status' : undefined} className="mt-4 text-sm text-muted-foreground">
              {pricing.isLoading ? 'Loading the credit costs.' : 'The credit costs could not be loaded right now.'} <Link to="/help/ai-credits" className={a}>AI credits and limits</Link> lists them.
            </p>
          )}
          <p className="text-xs text-muted-foreground">Each count is if you spend every credit on that one thing; in practice you mix. <Link to="/help/ai-credits" className={a}>AI credits and limits</Link></p>

          {p && ledger.length > 0 && (
            <div className="mt-6 rounded-sm border border-border bg-muted/40 p-4 sm:p-5" role="group" aria-labelledby="example">
              <h3 id="example" className="text-base font-semibold text-foreground">Example: one whole job search</h3>
              <p className="mt-1 flex items-baseline gap-2 text-sm text-muted-foreground">
                <span className="text-3xl font-semibold tabular-nums leading-none text-foreground">{creditCount(spent)}</span>
                credits of {n(total)}, and {creditCount(Math.max(0, total - spent))} still yours.
              </p>
              <div className="mt-3 flex h-4 gap-px overflow-hidden rounded-full bg-border" role="img" aria-label={`Example only: ${ledger.map((r) => `${r.count} ${r.noun[r.count === 1 ? 0 : 1]}`).join(', ')} use ${creditCount(spent)} of ${n(total)} credits, ${creditCount(Math.max(0, total - spent))} left`}>
                {ledger.map((r) => <span key={r.key} className={`h-full ${lookFor(r.key).dot}`} style={{ width: `${(r.sum / total) * 100}%`, minWidth: 4 }} />)}
              </div>
              <ul className="mt-3 grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-2">
                {ledger.map((r) => (
                  <li key={r.key} className="flex items-center gap-2 text-foreground">
                    <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${lookFor(r.key).dot}`} />
                    <span className="min-w-0">{r.count} {r.noun[r.count === 1 ? 0 : 1]} <span className="tabular-nums text-muted-foreground">({creditCount(r.sum)})</span></span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-muted-foreground">An example at the costs above, not a limit on how you spend them. Searching, filtering, tracking and autofill cost nothing.</p>
            </div>
          )}
        </section>
      )}

      {USD_BILLING_ENABLED ? (
        <SegmentedControl<Currency> ariaLabel="Currency" value={currency} onChange={pickCurrency} options={[{ value: 'INR', label: '₹ INR' }, { value: 'USD', label: '$ USD' }]} />
      ) : (
        <p className="-mt-6 max-w-prose text-sm text-muted-foreground">Priced in rupees for everyone. Cards from outside India work.</p>
      )}

      {/* Compare table */}
      <div className="[&>section]:mb-0"><Section title="Free, Plus and Pro, side by side" id="compare">
        <div className="overflow-hidden rounded-md border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-muted-foreground">
                <th scope="col" className="px-4 py-3 font-medium"><span className="sr-only">Feature</span></th>
                <th scope="col" className="w-24 bg-tint-blue px-3 py-3 font-medium text-foreground sm:w-36">Free</th>
                <th scope="col" className="w-24 bg-tint-yellow px-3 py-3 font-medium text-foreground sm:w-36">Plus</th>
                <th scope="col" className="w-24 bg-tint-lavender px-3 py-3 font-medium text-foreground sm:w-36">Pro</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {compare.map(([label, free, plus, pro]) => (
                <tr key={label}>
                  <th scope="row" className="px-4 py-3 text-left font-normal text-foreground">{label}</th>
                  <td className="px-3 py-3 text-muted-foreground"><span className="inline-flex items-center gap-1.5">{free}</span></td>
                  <td className="px-3 py-3 text-foreground"><span className="inline-flex items-center gap-1.5">{plus}</span></td>
                  <td className="px-3 py-3 text-foreground"><span className="inline-flex items-center gap-1.5">{pro}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!session && <p className="mt-3 text-sm text-muted-foreground">Free needs no card. <Link to="/signin" className={a}>Create a free account</Link>.</p>}
      </Section></div>

      <div className="flex items-start gap-3 rounded-md bg-tint-yellow p-4 text-sm">
        <Gift aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-foreground" />
        <p className="text-foreground"><span className="font-medium">Bring a friend.</span> When someone signs up through your invite link, you each get 20 bonus AI credits that last 60 days. You can earn up to 50 credits from invites in total. Find your link in <Link to="/account" className={a}>Account</Link>.</p>
      </div>

      <div className="[&>section]:mb-0"><Section title="Questions" id="faq">
        <div className="divide-y divide-border rounded-md border border-border bg-card">
          {FAQ.map((item) => (
            <details key={item.q} className="group px-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xs py-3.5 text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                {item.q}
                <span aria-hidden="true" className="text-lg leading-none text-muted-foreground transition-transform group-open:rotate-45">+</span>
              </summary>
              <p className="max-w-prose pb-4 text-sm text-muted-foreground">{item.a}</p>
            </details>
          ))}
        </div>
        <p className="mt-4 text-sm text-muted-foreground">
          Something else? Read <Link to="/privacy" className={a}>how your data is handled</Link> or <Link to="/contact" className={a}>get in touch</Link>.
        </p>
      </Section></div>
    </Page>
  );
}

/** During the beta the page says only that it is free (see BETA_FREE); the full plans page above returns when the flag is false. */
export function Pricing() {
  const [searchParams] = useSearchParams();
  const reason = searchParams.get('reason');
  if (!BETA_FREE) return <PricingPlans />;
  return (
    <Page>
      <PageHeader title="Pricing" />
      {reason && (
        <div role="status" className="mb-4 rounded-md border border-border bg-card px-4 py-3 text-sm text-foreground">
          {reason}
        </div>
      )}
      <div>
        <p className="text-base text-foreground">Free during the beta; paid plans will come later.</p>
        <p className="mt-3 text-base"><Link to="/report" className={a}>Tell us what you would pay for</Link></p>
      </div>
    </Page>
  );
}
