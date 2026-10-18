import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Page, PageHeader, Section } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { SegmentedControl } from '../../components/ui/segmented';
import { PlanBadge } from '../../components/billing/PlanBadge';
import { useAuth } from '../../context/AuthContext';
import { USD_BILLING_ENABLED, allowanceSummary, billableCurrency, formatPrice, offeredPrices, planById, quarterlySaving, withGst } from '../../lib/saas/plans';
import { useAllowances, useFreeCredits, usePlanCatalogue } from '../../lib/saas/hooks';
import type { BillingInterval, Currency } from '../../lib/saas/types';
import { detectCountryFromIP, getInitialCurrency, savePreferredCurrency } from '../../lib/geoPricing';
import { PlanCompare } from '../../components/billing/PlanCompare';
import { cn } from '../../lib/utils';

const pro = planById('pro');
const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

// ponytail: the refund window is product copy, confirm with the owner before launch.
const FAQ: { q: string; a: string }[] = [
  {
    q: 'Is Free really free?',
    a: 'Yes. Search, filters, the pipeline, follow-ups, your profile, extension autofill and export are free with no account, no card and no time limit. The AI features have a small monthly allowance on Free, and Pro raises it.',
  },
  {
    q: 'Can I cancel any time?',
    a: 'Yes, from Account › Billing. Pro stays on until the end of the period you paid for, then your account moves to Free. There is no cancellation fee.',
  },
  {
    q: 'What happens to my data if I cancel?',
    a: 'Nothing is deleted. Your profile, pipeline, drafts and past AI results stay, and every free feature keeps working. You can export or delete your data whenever you like.',
  },
  {
    q: 'Do you offer refunds?',
    a: 'If Pro is not working for you, write to us within 7 days of your first payment for a full refund. Renewals are not refunded, but you can cancel before the next one.',
  },
  {
    q: 'Do I get a GST invoice?',
    a: 'Every payment comes with an invoice, emailed to you and listed in Account › Billing. Prices in rupees exclude GST; 18% GST is added at checkout and shown on the invoice.',
  },
  {
    q: 'What if I run out of AI credits?',
    a: 'AI features pause until your credits reset at the start of the next billing month. Everything that does not use AI keeps working.',
  },
];

/** A plan's column head: name, price and the GST total. */
function PlanHead({ name, tagline, current, price, unit, total, note }: { name: string; tagline: string; current: boolean; price: string; unit: string; total?: string; note: string }) {
  return (
    <div className="text-left">
      <h2 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-lg font-semibold text-foreground">
        {name}
        {current && <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium text-muted-foreground', name === 'Pro' ? 'bg-card' : 'bg-muted')}>Current plan</span>}
      </h2>
      <p className="mt-0.5 hidden text-sm text-muted-foreground sm:block">{tagline}</p>
      <p className="mt-3 text-2xl font-semibold tracking-tight tabular-nums text-foreground sm:text-4xl">{price}</p>
      <p className="mt-1 text-xs text-muted-foreground sm:text-sm">{unit}</p>
      {total && <p className="mt-1 text-xs font-medium tabular-nums text-foreground sm:text-sm">{total}</p>}
      <p className="mt-1 hidden text-xs text-muted-foreground sm:block">{note}</p>
    </div>
  );
}

/** Free vs Pro, with INR/USD and monthly/3-month prices. Browsable without signing in. */
export function Pricing() {
  const { session } = useAuth();
  const [picked, setBilling] = useState<BillingInterval | null>(null);
  const catalogue = usePlanCatalogue();
  const freeCredits = useFreeCredits();
  const allowances = useAllowances();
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

  const currentPlan = session?.subscription.plan ?? null;
  const isPro = currentPlan === 'pro';
  // The 3-month plan shows only once the API sells it (an older API has no catalogue: monthly only).
  const offered = offeredPrices(catalogue.data, currency);
  const hasQuarter = offered.some((p) => p.interval === 'quarter');
  const billing: BillingInterval = hasQuarter ? picked ?? 'quarter' : 'month';
  const saving = quarterlySaving(offered);
  const price = offered.find((p) => p.interval === billing);
  const monthly = offered.find((p) => p.interval === 'month');
  const checkout = `/checkout?interval=${billing}&currency=${currency}`;
  const proHref = session ? checkout : `/signin?next=${encodeURIComponent(checkout)}`;
  const proCta = isPro ? (
    <Button asChild className="w-full"><Link to="/account/billing">Manage billing</Link></Button>
  ) : (
    <Button asChild variant="primary" className="w-full"><Link to={proHref}>{session ? 'Upgrade to Pro' : 'Sign in to get Pro'}</Link></Button>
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
        description="Finding and tracking jobs is free. Pro adds the AI that reads each posting, scores your fit and drafts your applications."
      />

      {/* Phones: the toggle sits above the table; wider screens put it in the table's empty corner. */}
      <div className="mb-6 flex flex-wrap items-center gap-3 sm:hidden">{controls}</div>

      <PlanCompare
        freeCredits={freeCredits}
        corner={<div className="hidden flex-col items-start gap-3 sm:flex">{controls}</div>}
        head={{
          free: (
            <PlanHead name="Free" tagline="Search, track and autofill." current={currentPlan === 'free'} price={formatPrice({ amount: 0, currency, interval: 'month' })} unit="forever" note="No card needed." />
          ),
          pro: (
            <PlanHead
              name="Pro"
              tagline="AI that reads every posting for you."
              current={isPro}
              price={price ? formatPrice(price) : '–'}
              unit={`${billing === 'quarter' ? 'every 3 months' : 'a month'}${currency === 'INR' ? ' + GST' : ''}`}
              total={price && currency === 'INR' ? `${formatPrice({ ...price, amount: withGst(price.amount) })} incl. 18% GST` : undefined}
              note={billing === 'quarter' && monthly ? `Instead of ${formatPrice({ ...monthly, amount: monthly.amount * 3 })} paid monthly.` : 'Cancel any time.'}
            />
          ),
          ctas: { free: freeCta, pro: proCta },
        }}
      />
      {/* Phones: the column heads are too narrow for buttons. */}
      <div className="mt-6 flex flex-col gap-2 sm:hidden">
        {proCta}
        {freeCta}
      </div>
      {session && (
        <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          Signed in as <span className="text-foreground">{session.user.email}</span> <PlanBadge plan={session.subscription.plan} />
        </p>
      )}

      <div className="mt-12">
        {allowances ? (
        <Section title="What the AI allowances cover" id="credits">
          <div className="max-w-prose space-y-3 text-sm text-muted-foreground">
            <p>
              Each AI feature has its own monthly allowance. A job match evaluation is one job scored against your profile. A draft is
              one cover letter, cold email or tailored resume. An AI answer is one application question answered, in the app or by the
              browser extension; filling the usual form fields never uses one. A resume import reads your resume into your profile.
            </p>
            <p>
              Pro includes <span className="text-foreground">{allowanceSummary(allowances.pro)}</span>. Free includes {allowanceSummary(allowances.free)}.
            </p>
            <p>
              Free allowances reset on the 1st of each month, Pro's at the start of each billing month, and they do not roll over
              {hasQuarter && <>, on the 3-month plan too: the allowance comes every month, not three months' worth at once</>}.
              A request that fails uses nothing, and searching, filtering and tracking never count.
            </p>
          </div>
        </Section>
        ) : (
        <Section title="What is an AI credit?" id="credits">
          <div className="max-w-prose space-y-3 text-sm text-muted-foreground">
            <p>
              One credit is one AI action: scoring a job against your profile, drafting a cover letter or an answer, or reading your resume
              into your profile. Pro includes <span className="text-foreground">{pro.credits} credits a month</span>,
              enough to evaluate and apply to a dozen or more jobs every day.
              {freeCredits > 0 && <> Free accounts get {freeCredits} a month to try them.</>}
            </p>
            <p>
              Credits reset at the start of each billing month and do not roll over
              {hasQuarter && <>, on the 3-month plan too: {pro.credits} every month, not {(pro.credits * 3).toLocaleString("en-IN")} at once</>}.
              Searching, filtering and tracking never use credits.
            </p>
          </div>
        </Section>
        )}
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
