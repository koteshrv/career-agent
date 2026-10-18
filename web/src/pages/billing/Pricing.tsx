import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Page, PageHeader, Section } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { SegmentedControl } from '../../components/ui/segmented';
import { PlanBadge } from '../../components/billing/PlanBadge';
import { useAuth } from '../../context/AuthContext';
import { USD_BILLING_ENABLED, billableCurrency, formatPrice, offeredPrices, quarterlySaving } from '../../lib/saas/plans';
import { useCreditWeights, usePlanCatalogue, usePlanCredits } from '../../lib/saas/hooks';
import { creditBuys } from '../../lib/saas/limits';
import type { BillingInterval, Currency } from '../../lib/saas/types';
import { detectCountryFromIP, getInitialCurrency, savePreferredCurrency } from '../../lib/geoPricing';
import { PlanCompare } from '../../components/billing/PlanCompare';
import { cn } from '../../lib/utils';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

// ponytail: the refund window is product copy, confirm with the owner before launch.
const FAQ: { q: string; a: string }[] = [
  {
    q: 'Is Free really free?',
    a: 'Yes. Search, filters, the pipeline, follow-ups, your profile, extension autofill and export are free with no card and no time limit. Free also gets a few AI credits each month to try the AI; Basic and Pro add more.',
  },
  {
    q: 'What is the difference between Basic and Pro?',
    a: 'Both include every AI feature. Basic is 400 AI credits a month for the jobs you pick yourself. Pro is 1,000 a month, keeps up to 4 resumes, and adds background matching: new jobs are scored for you every few hours, with alerts on your phone or browser.',
  },
  {
    q: 'Can I switch between Basic and Pro?',
    a: 'Yes, from Account › Billing. Moving up to Pro starts as soon as you pay; Basic stops then and its unused days are refunded to your payment method. Moving down to Basic happens at your next renewal, and Pro stays until then.',
  },
  {
    q: 'Can I cancel any time?',
    a: 'Yes, from Account › Billing. Your plan stays on until the end of the period you paid for, then your account moves to Free. There is no cancellation fee.',
  },
  {
    q: 'My card cannot auto-renew. Can I still pay?',
    a: 'Yes. Some cards and UPI apps cannot hold a recurring payment. At checkout, choose to pay once: one month of Basic or Pro, or 3 months of Pro, with no auto-renew. When it ends you move to Free, and you can pay again whenever you like.',
  },
  {
    q: 'What happens to my data if I cancel?',
    a: 'Nothing is deleted. Your profile, pipeline, drafts and past AI results stay, and every free feature keeps working. You can export or delete your data whenever you like.',
  },
  {
    q: 'Do you offer refunds?',
    a: 'If your plan is not working for you, write to us within 7 days of your first payment for a full refund. Renewals are not refunded, but you can cancel before the next one.',
  },
  {
    q: 'Do I get a receipt?',
    a: 'Every payment comes with a receipt, emailed to you and listed in Account › Billing. The price you see is the whole amount you pay.',
  },
  {
    q: 'What if I run out of AI credits?',
    a: 'AI features pause until your credits reset at the start of the next month, or you can move up a plan. Everything that does not use AI keeps working.',
  },
];

/** A plan's column head: name and price. */
function PlanHead({ name, tagline, current, price, unit, note }: { name: string; tagline: string; current: boolean; price: string; unit: string; note: string }) {
  return (
    <div className="text-left">
      <h2 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-lg font-semibold text-foreground">
        {name}
        {current && <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium text-muted-foreground', name === 'Pro' ? 'bg-card' : 'bg-muted')}>Current plan</span>}
      </h2>
      <p className="mt-0.5 hidden text-sm text-muted-foreground sm:block">{tagline}</p>
      <p className="mt-3 text-2xl font-semibold tracking-tight tabular-nums text-foreground sm:text-4xl">{price}</p>
      <p className="mt-1 text-xs text-muted-foreground sm:text-sm">{unit}</p>
      <p className="mt-1 hidden text-xs text-muted-foreground sm:block">{note}</p>
    </div>
  );
}

/** Free, Basic and Pro, with INR/USD and monthly/3-month prices. Browsable without signing in. */
export function Pricing() {
  const { session } = useAuth();
  const [picked, setBilling] = useState<BillingInterval | null>(null);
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
  // The 3-month plan shows only once the API sells it (an older API has no catalogue: monthly only). Basic is monthly only.
  const offered = offeredPrices(catalogue.data, currency);
  const basicPrice = offeredPrices(catalogue.data, currency, 'basic')[0];
  const hasQuarter = offered.some((p) => p.interval === 'quarter');
  const billing: BillingInterval = hasQuarter ? picked ?? 'quarter' : 'month';
  const saving = quarterlySaving(offered);
  const price = offered.find((p) => p.interval === billing);
  const monthly = offered.find((p) => p.interval === 'month');
  const signinFirst = (to: string) => (session ? to : `/signin?next=${encodeURIComponent(to)}`);
  const checkoutLink = (plan: 'basic' | 'pro', interval: BillingInterval) => signinFirst(`/checkout?plan=${plan}&interval=${interval}&currency=${currency}`);
  const manage = <Button asChild className="w-full"><Link to="/account/billing">Manage billing</Link></Button>;
  const proCta = currentPlan === 'pro' ? manage : (
    <Button asChild variant="primary" className="w-full">
      <Link to={checkoutLink('pro', billing)}>{!session ? 'Sign in to get Pro' : currentPlan === 'basic' ? 'Upgrade to Pro' : 'Get Pro'}</Link>
    </Button>
  );
  const basicCta = currentPlan === 'basic' ? manage : currentPlan === 'pro' ? (
    <Button asChild className="w-full">
      <Link to="/account/billing">{sub?.nextPlan === 'basic' ? 'Switching at renewal' : 'Switch at renewal'}</Link>
    </Button>
  ) : (
    <Button asChild className="w-full"><Link to={checkoutLink('basic', 'month')}>{session ? 'Get Basic' : 'Sign in to get Basic'}</Link></Button>
  );
  const controls = (
    <>
      {hasQuarter && (
        <SegmentedControl<BillingInterval>
          ariaLabel="Billing period"
          value={billing}
          onChange={setBilling}
          options={[
            { value: 'month', label: 'Monthly' },
            { value: 'quarter', label: <>3 months{saving > 0 && <span className="text-xs font-semibold text-success">Save {saving}%</span>}</> },
          ]}
        />
      )}
      {USD_BILLING_ENABLED ? (
        <SegmentedControl<Currency>
          ariaLabel="Currency"
          value={currency}
          onChange={pickCurrency}
          options={[{ value: 'INR', label: '₹ INR' }, { value: 'USD', label: '$ USD' }]}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          Priced in rupees for everyone. Cards from outside India work; billing in your own currency is coming soon.
        </p>
      )}
    </>
  );
  const freeCta = <Button asChild className="w-full"><Link to={session ? '/jobs' : '/signin'}>{session ? 'Go to jobs' : 'Create a free account'}</Link></Button>;

  return (
    <Page>
      <PageHeader
        title="Pricing"
        description="Finding and tracking jobs is free. Basic and Pro add the AI that reads each posting, scores your fit and drafts your applications."
      />

      {/* Phones: the toggle sits above the table; wider screens put it in the table's empty corner. */}
      <div className="mb-6 flex flex-wrap items-center gap-3 sm:hidden">{controls}</div>

      <PlanCompare
        corner={<div className="hidden flex-col items-start gap-3 sm:flex">{controls}</div>}
        head={{
          free: (
            <PlanHead name="Free" tagline="Search, track and autofill." current={currentPlan === 'free'} price={formatPrice({ amount: 0, currency, interval: 'month' })} unit="forever" note="No card needed." />
          ),
          basic: (
            <PlanHead
              name="Basic"
              tagline="AI for the jobs you pick."
              current={currentPlan === 'basic'}
              price={basicPrice ? formatPrice(basicPrice) : '–'}
              unit="a month"
              note={billing === 'quarter' ? 'Monthly only.' : 'Cancel any time.'}
            />
          ),
          pro: (
            <PlanHead
              name="Pro"
              tagline="AI that reads every posting for you."
              current={currentPlan === 'pro'}
              price={price ? formatPrice(price) : '–'}
              unit={billing === 'quarter' ? 'every 3 months' : 'a month'}
              note={billing === 'quarter' && monthly ? `Instead of ${formatPrice({ ...monthly, amount: monthly.amount * 3 })} paid monthly.` : 'Cancel any time.'}
            />
          ),
          ctas: { free: freeCta, basic: basicCta, pro: proCta },
        }}
      />
      {session && (
        <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          Signed in as <span className="text-foreground">{session.user.email}</span> <PlanBadge plan={session.subscription.plan} />
        </p>
      )}

      <div className="mt-12">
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
              Free credits reset on the 1st of each month, Basic's and Pro's at the start of each billing month, and they do not roll over
              {hasQuarter && <>, on the 3-month plan too: {credits.pro.toLocaleString('en-IN')} every month, not three months' worth at once</>}.
              A request that fails uses nothing, and searching, filtering and tracking never count.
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
