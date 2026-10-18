import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Minus } from 'lucide-react';
import { Page, PageHeader, Section } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { SegmentedControl } from '../../components/ui/segmented';
import { PlanBadge } from '../../components/billing/PlanBadge';
import { useAuth } from '../../context/AuthContext';
import { PLANS, USD_BILLING_ENABLED, billableCurrency, formatPrice, offeredPrices, planById, quarterlySaving, withGst } from '../../lib/saas/plans';
import { useFreeCredits, usePlanCatalogue } from '../../lib/saas/hooks';
import type { BillingInterval, Currency } from '../../lib/saas/types';
import { detectCountryFromIP, getInitialCurrency, savePreferredCurrency } from '../../lib/geoPricing';
import { cn } from '../../lib/utils';

const pro = planById('pro');
const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

const compareRows = (freeCredits: number): { label: string; free: boolean | string; pro: boolean | string }[] => [
  { label: 'Job search across every indexed employer', free: true, pro: true },
  { label: 'Search filters', free: true, pro: true },
  { label: 'Application pipeline and follow-ups', free: true, pro: true },
  { label: 'Profile and extension autofill', free: true, pro: true },
  { label: 'Export your data', free: true, pro: true },
  { label: 'AI credits each month', free: freeCredits > 0 ? String(freeCredits) : false, pro: String(pro.credits) },
  { label: 'AI match score and fit summary', free: freeCredits > 0, pro: true },
  { label: 'Cover letters, answers and outreach drafts', free: freeCredits > 0, pro: true },
  { label: 'Fill your profile from your resume', free: freeCredits > 0, pro: true },
  { label: 'Alerts for new matches (daily email or push)', free: false, pro: true },
];

// ponytail: the refund window is product copy, confirm with the owner before launch.
const FAQ: { q: string; a: string }[] = [
  {
    q: 'Is Free really free?',
    a: 'Yes. Search, filters, the pipeline, follow-ups, your profile, extension autofill and export are free with no account, no card and no time limit. Only the features that call an AI model need Pro.',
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

function Cell({ v }: { v: boolean | string }) {
  if (typeof v === 'string') return <span className="tabular-nums font-medium text-foreground">{v}</span>;
  const Icon = v ? Check : Minus;
  return (
    <>
      <Icon aria-hidden="true" className={cn('mx-auto size-4', v ? 'text-success' : 'text-muted-foreground/60')} />
      <span className="sr-only">{v ? 'Included' : 'Not included'}</span>
    </>
  );
}

/** Free vs Pro, with INR/USD and monthly/3-month prices. Browsable without signing in. */
export function Pricing() {
  const { session } = useAuth();
  const [picked, setBilling] = useState<BillingInterval | null>(null);
  const catalogue = usePlanCatalogue();
  const freeCredits = useFreeCredits();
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

  return (
    <Page>
      <PageHeader
        title="Pricing"
        description="Finding and tracking jobs is free. Pro adds the AI that reads each posting, scores your fit and drafts your applications."
      />

      <div className="mb-6 flex flex-wrap items-center gap-3">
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
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {PLANS.map((plan) => {
          const isCurrent = currentPlan === plan.id;
          const isProCard = plan.id === 'pro';
          return (
            <section
              key={plan.id}
              aria-labelledby={`plan-${plan.id}`}
              className={cn('flex flex-col rounded-md border bg-card p-6', isProCard ? 'border-primary' : 'border-border')}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 id={`plan-${plan.id}`} className="text-lg font-semibold text-foreground">{plan.name}</h2>
                {isCurrent && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Current plan</span>}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">{plan.tagline}</p>

              <div className="mt-5 min-h-[6rem]">
                <p className="flex items-baseline gap-1">
                  <span className="text-4xl font-semibold tracking-tight tabular-nums text-foreground">
                    {isProCard && price ? formatPrice(price) : formatPrice({ amount: 0, currency, interval: 'month' })}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {isProCard ? `${billing === 'quarter' ? 'every 3 months' : 'a month'}${currency === 'INR' ? ' + 18% GST' : ''}` : 'forever'}
                  </span>
                </p>
                {isProCard && price && currency === 'INR' && (
                  <p className="mt-1 text-sm font-medium tabular-nums text-foreground">{formatPrice({ ...price, amount: withGst(price.amount) })} incl. GST</p>
                )}
                <p className="mt-1 text-sm text-muted-foreground">
                  {!isProCard
                    ? 'No card needed.'
                    : billing === 'quarter' && monthly
                      ? `Billed every 3 months, instead of ${formatPrice({ ...monthly, amount: monthly.amount * 3 })} paid monthly.`
                      : 'Billed monthly. Cancel any time.'}
                </p>
              </div>

              <ul className="mt-5 flex-1 space-y-2.5 text-sm">
                {(plan.id === 'free' && freeCredits > 0 ? [...plan.features, `${freeCredits} AI credits a month to try match scores and drafts`] : plan.features).map((f) => (
                  <li key={f} className="flex gap-2.5 text-foreground">
                    <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
                    {f}
                  </li>
                ))}
              </ul>

              <div className="mt-6">
                {isProCard ? (
                  isPro ? (
                    <Button asChild className="w-full"><Link to="/account/billing">Manage billing</Link></Button>
                  ) : (
                    <Button asChild variant="primary" className="w-full">
                      <Link to={proHref}>{session ? 'Upgrade to Pro' : 'Sign in to get Pro'}</Link>
                    </Button>
                  )
                ) : (
                  <Button asChild className="w-full"><Link to={session ? '/jobs' : '/signin'}>{session ? 'Go to jobs' : 'Create a free account'}</Link></Button>
                )}
              </div>
            </section>
          );
        })}
      </div>
      {session && (
        <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          Signed in as <span className="text-foreground">{session.user.email}</span> <PlanBadge plan={session.subscription.plan} />
        </p>
      )}

      <div className="mt-12">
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
      </div>

      <Section title="Compare plans" id="compare">
        <div className="overflow-x-auto rounded-md border border-border bg-card">
          <table className="w-full text-sm">
            <caption className="sr-only">Features included in Free and Pro</caption>
            <thead>
              <tr className="border-b border-border text-left">
                <th scope="col" className="px-4 py-3 font-medium text-muted-foreground">Feature</th>
                <th scope="col" className="w-16 px-3 py-3 text-center font-medium text-foreground sm:w-24">Free</th>
                <th scope="col" className="w-16 px-3 py-3 text-center font-medium text-foreground sm:w-24">Pro</th>
              </tr>
            </thead>
            <tbody>
              {compareRows(freeCredits).map((row) => (
                <tr key={row.label} className="border-b border-border last:border-0">
                  <th scope="row" className="px-4 py-3 text-left font-normal text-foreground">{row.label}</th>
                  <td className="px-3 py-3 text-center"><Cell v={row.free} /></td>
                  <td className="px-3 py-3 text-center"><Cell v={row.pro} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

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
