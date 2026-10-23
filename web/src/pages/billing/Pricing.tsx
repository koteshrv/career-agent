import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Page, PageHeader, Section } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { SegmentedControl } from '../../components/ui/segmented';
import { PlanBadge } from '../../components/billing/PlanBadge';
import { useAuth } from '../../context/AuthContext';
import { USD_BILLING_ENABLED, billableCurrency, formatPrice, offeredPrices, quarterlySaving } from '../../lib/saas/plans';
import { useCreditWeights, usePlanCatalogue, usePlanCredits } from '../../lib/saas/hooks';
import { RESULT_LIMITS, RESUME_LIMITS, creditBuys } from '../../lib/saas/limits';
import type { BillingInterval, Currency } from '../../lib/saas/types';
import { detectCountryFromIP, getInitialCurrency, savePreferredCurrency } from '../../lib/geoPricing';
import { PlanCompare } from '../../components/billing/PlanCompare';
import { BETA_FREE } from '../../lib/beta';
import { cn } from '../../lib/utils';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: 'Is Free really free?',
    a: 'Yes. Search, filters, the pipeline, follow-ups, your profile, extension autofill and export are free with no card and no time limit, kept in your account on every device. Free also gets a few AI credits each month to try the AI; Basic and Pro add more.',
  },
  {
    q: 'What is the difference between Basic and Pro?',
    a: `Both include every AI feature. Basic is 400 AI credits a month for the jobs you pick yourself. Pro is 1,000 a month, keeps up to ${RESUME_LIMITS.pro} resumes, and adds background matching: new jobs are scored for you every few hours, without using your credits, with alerts by push or Telegram.`,
  },
  {
    q: 'Can I cancel, switch plans or get a refund?',
    a: <>You can cancel from Account › Billing at any time, with no fee: your plan runs to the end of the period you paid for, and nothing is deleted. You switch between Basic and Pro there too. A card that cannot auto-renew can pay once at checkout. Refunds: payments are non-refundable, so there is no refund for a change of mind, unused credits or part of a period; a payment taken in error is always refunded. Every payment comes with a receipt, and the price you see is the whole amount. <Link to="/help/billing-and-refunds" className={a}>Billing, refunds and cancelling</Link> has the details.</>,
  },
  {
    q: 'What if I run out of AI credits?',
    a: <>AI features pause until your credits reset, or you can move up a plan. Everything that does not use AI keeps working. See <Link to="/help/ai-credits" className={a}>AI credits and limits</Link>.</>,
  },
];

/** One plan's card. Its rows sit on the cards' shared grid rows, so prices and buttons line up whatever the text above them says. */
function PlanCard({ name, tagline, current, price, unit, billing, cta, points, pro }: {
  name: string; tagline: string; current: boolean; price: string; unit: string; billing: React.ReactNode; cta: React.ReactNode; points: string[]; pro?: boolean;
}) {
  return (
    <section
      aria-label={name}
      className={cn('row-span-6 mb-4 grid grid-rows-subgrid gap-y-0 rounded-md border p-5 md:mb-0', pro ? 'border-border-strong bg-primary-soft' : 'border-border bg-card')}
    >
      <h2 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-lg font-semibold text-foreground">
        {name}
        {current && <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium text-muted-foreground', pro ? 'bg-card' : 'bg-muted')}>Current plan</span>}
      </h2>
      <p className="mt-0.5 text-sm text-muted-foreground">{tagline}</p>
      <p className="mt-4 flex flex-wrap items-baseline gap-x-1.5">
        <span className="text-4xl font-semibold tracking-tight tabular-nums text-foreground">{price}</span>
        <span className="text-sm text-muted-foreground">{unit}</span>
      </p>
      <div className="mt-2 text-sm text-muted-foreground">{billing}</div>
      <div className="mt-4">{cta}</div>
      <ul className="mt-5 space-y-2 text-sm text-foreground">
        {points.map((t) => (
          <li key={t} className="flex gap-2">
            <Check aria-hidden="true" strokeWidth={2.25} className="mt-0.5 size-4 shrink-0 text-success" />
            {t}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Free, Basic and Pro, with INR/USD prices; Pro also sells 3 months at once. Browsable without signing in. */
function PricingPlans() {
  const { session } = useAuth();
  const [proInterval, setProInterval] = useState<BillingInterval>('month');
  const catalogue = usePlanCatalogue();
  const credits = usePlanCredits();
  const buys = creditBuys(useCreditWeights());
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

  const sub = session?.subscription;
  const currentPlan = sub?.plan ?? null;
  // The 3-month Pro shows only once the API sells it (an older API has no catalogue: monthly only). Basic is monthly only.
  const offered = offeredPrices(catalogue.data, currency);
  const basicPrice = offeredPrices(catalogue.data, currency, 'basic')[0];
  const monthly = offered.find((p) => p.interval === 'month');
  const quarter = offered.find((p) => p.interval === 'quarter');
  const saving = quarterlySaving(offered);
  const interval: BillingInterval = quarter ? proInterval : 'month';
  const signinFirst = (to: string) => (session ? to : `/signin?next=${encodeURIComponent(to)}`);
  const checkoutLink = (plan: 'basic' | 'pro', i: BillingInterval) => signinFirst(`/checkout?plan=${plan}&interval=${i}&currency=${currency}`);
  const manage = <Button asChild className="w-full"><Link to="/account/billing">Manage billing</Link></Button>;
  const proCta = currentPlan === 'pro' ? manage : (
    <Button asChild variant="primary" className="w-full">
      <Link to={checkoutLink('pro', interval)}>{!session ? 'Sign in to get Pro' : currentPlan === 'basic' ? 'Upgrade to Pro' : 'Get Pro'}</Link>
    </Button>
  );
  const basicCta = currentPlan === 'basic' ? manage : currentPlan === 'pro' ? (
    <Button asChild className="w-full">
      <Link to="/account/billing">{sub?.nextPlan === 'basic' ? 'Switching at renewal' : 'Switch at renewal'}</Link>
    </Button>
  ) : (
    <Button asChild className="w-full"><Link to={checkoutLink('basic', 'month')}>{session ? 'Get Basic' : 'Sign in to get Basic'}</Link></Button>
  );
  const freeCta = <Button asChild className="w-full"><Link to={session ? '/jobs' : '/signin'}>{session ? 'Go to jobs' : 'Create a free account'}</Link></Button>;
  // Pro's own choice of how to pay, inside its card: the 3-month price is a Pro thing, not a page-wide toggle.
  const radio = 'size-4 shrink-0 accent-primary';
  const proBilling = quarter && monthly && currentPlan !== 'pro' ? (
    <fieldset className="space-y-1.5">
      <legend className="sr-only">How to pay for Pro</legend>
      <label className="flex cursor-pointer items-center gap-2 text-foreground">
        <input type="radio" name="pro-interval" className={radio} checked={interval === 'month'} onChange={() => setProInterval('month')} />
        Monthly
      </label>
      <label className="flex cursor-pointer flex-wrap items-center gap-x-2 text-foreground">
        <input type="radio" name="pro-interval" className={radio} checked={interval === 'quarter'} onChange={() => setProInterval('quarter')} />
        3 months, {formatPrice(quarter)}
        {saving > 0 && <span className="text-xs font-medium text-success">Save {saving}%</span>}
      </label>
    </fieldset>
  ) : 'Billed monthly. Cancel any time.';
  const hasBasic = Boolean(basicPrice);
  const n = (v: number) => v.toLocaleString('en-IN');

  return (
    <Page>
      <PageHeader
        title="Pricing"
        description="Finding and tracking jobs is free. Basic and Pro add the AI that reads each posting, scores your fit and drafts your applications."
      />

      <div className={cn('grid gap-x-4', hasBasic ? 'md:grid-cols-3' : 'md:grid-cols-2')}>
        <PlanCard
          name="Free"
          tagline="Search, track and autofill."
          current={currentPlan === 'free'}
          price={formatPrice({ amount: 0, currency, interval: 'month' })}
          unit="forever"
          billing="No card needed."
          cta={freeCta}
          points={[`${n(credits.free)} AI credits a month to try the AI`, 'Search, pipeline, autofill and export']}
        />
        {hasBasic && (
          <PlanCard
            name="Basic"
            tagline="AI for the jobs you pick."
            current={currentPlan === 'basic'}
            price={formatPrice(basicPrice)}
            unit="a month"
            billing="Billed monthly. Cancel any time."
            cta={basicCta}
            points={['Everything in Free', `${n(credits.basic)} AI credits a month`, 'Match scores, drafts and tailored resumes for the jobs you pick']}
          />
        )}
        <PlanCard
          pro
          name="Pro"
          tagline="AI that reads every posting for you."
          current={currentPlan === 'pro'}
          price={monthly ? formatPrice(monthly) : '–'}
          unit="a month"
          billing={proBilling}
          cta={proCta}
          points={[
            hasBasic ? 'Everything in Basic' : 'Everything in Free',
            `${n(credits.pro)} AI credits a month`,
            'Background matching on every new posting',
            'Match alerts by push or Telegram',
            `${n(RESULT_LIMITS.pro)} results per search, ${RESUME_LIMITS.pro} resumes`,
          ]}
        />
      </div>
      {USD_BILLING_ENABLED ? (
        <SegmentedControl<Currency>
          ariaLabel="Currency"
          className="mt-4"
          value={currency}
          onChange={pickCurrency}
          options={[{ value: 'INR', label: '₹ INR' }, { value: 'USD', label: '$ USD' }]}
        />
      ) : (
        <p className="mt-4 max-w-prose text-sm text-muted-foreground">
          Priced in rupees for everyone. Cards from outside India work; billing in your own currency is coming soon.
        </p>
      )}

      {session && (
        <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          Signed in as <span className="text-foreground">{session.user.email}</span> <PlanBadge plan={session.subscription.plan} />
        </p>
      )}

      <div className="mt-12">
        <Section title="Compare the plans" id="compare">
          <PlanCompare />
        </Section>
        <Section title="What an AI credit buys" id="credits">
          <div className="max-w-prose space-y-3 text-sm text-muted-foreground">
            <p>
              Every plan has one monthly pool of AI credits, and each AI action spends its share: <span className="text-foreground">{buys}</span>.
              An extension answer is one application question answered by the browser extension; filling the usual form fields never uses one.
            </p>
            <p>
              Free includes {credits.free.toLocaleString('en-IN')} credits a month, Basic {credits.basic.toLocaleString('en-IN')} and Pro{' '}
              <span className="text-foreground">{credits.pro.toLocaleString('en-IN')}</span>.
            </p>
            <p>
              Credits reset every month and do not roll over. A request that fails uses nothing, and searching, filtering and tracking never
              count. <Link to="/help/ai-credits" className={a}>AI credits and limits</Link> has when they reset and the daily limits.
            </p>
          </div>
        </Section>
      </div>

      <Section title="Questions" id="faq">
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
      </Section>
    </Page>
  );
}

/** During the beta the page says only that it is free (see BETA_FREE); the full plans page above returns when the flag is false. */
export function Pricing() {
  if (!BETA_FREE) return <PricingPlans />;
  return (
    <Page>
      <PageHeader title="Pricing" />
      <div>
        <p className="text-base text-foreground">Free during the beta; paid plans will come later.</p>
        <p className="mt-3 text-base"><Link to="/report" className={a}>Tell us what you would pay for</Link></p>
      </div>
    </Page>
  );
}
