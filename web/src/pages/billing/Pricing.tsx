import { useEffect, useState } from 'react';
import { Check, Gift, Receipt, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Page, PageHeader, Section } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { SegmentedControl } from '../../components/ui/segmented';
import { useAuth } from '../../context/AuthContext';
import { SOLD_PLAN, USD_BILLING_ENABLED, billableCurrency, formatPrice } from '../../lib/saas/plans';
import { usePlanCredits, usePricing } from '../../lib/saas/hooks';
import { credits as creditCount } from '../../lib/saas/limits';
import type { Currency, Pricing } from '../../lib/saas/types';
import { detectCountryFromIP, getInitialCurrency, savePreferredCurrency } from '../../lib/geoPricing';
import { BETA_FREE } from '../../lib/beta';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: 'Is Free really free?',
    a: 'Yes. Search, filters, the pipeline, follow-ups, your profile, extension autofill and export are free with no card and no time limit, kept in your account on every device. Free also gets a few AI credits each month to try the AI; Pro adds 400.',
  },
  {
    q: 'What does Pro include?',
    a: 'Pro is one pass for 30 days with 400 AI credits, on top of everything in Free (search, the pipeline and extension autofill): match scores and fit summaries, cover letters, answers, outreach drafts, tailored resumes and reading your resume into your profile, for the jobs you pick yourself. Credits reset when your next pass starts; they do not roll over.',
  },
  {
    q: 'Does it renew? Can I get a refund?',
    a: <>Passes are one payment with no auto-renew, so there is nothing to cancel: your plan runs to the end of the period you paid for, then moves to Free, and nothing is deleted. No refunds once the pass is used; a payment taken twice by mistake is always refunded. Every payment comes with a receipt by email. The price is as shown at checkout. No GST is charged. <Link to="/help/billing-and-refunds" className={a}>Billing and refunds</Link> has the details.</>,
  },
  {
    q: 'What if I run out of AI credits?',
    a: <>AI features pause until your credits reset, or you can get Pro if you are on Free. Everything that does not use AI keeps working. See <Link to="/help/ai-credits" className={a}>AI credits and limits</Link>.</>,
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

const Tick = () => <Check aria-hidden="true" strokeWidth={2.25} className="size-4 shrink-0 text-success" />;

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
  const { early } = p;
  return (
    <div className="mt-5">
      {early.active && <p className="text-sm font-medium text-foreground">Early-joiner price</p>}
      <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-6xl font-semibold tracking-tight tabular-nums text-foreground">{inr(p.price)}</span>
        {early.active && (
          <>
            <s className="text-xl tabular-nums text-muted-foreground"><span className="sr-only">List price </span>{inr(p.list)}</s>
            <span className="text-sm tabular-nums text-foreground">Save {inr(p.list - p.price)}</span>
          </>
        )}
        <span className="basis-full text-sm text-muted-foreground sm:basis-auto">once, for {days} days</span>
      </p>
      {early.active && (
        <>
          <p className="mt-3 text-sm text-foreground">First {early.limit} buyers, then {inr(p.list)}.</p>
          <p className="mt-1 text-sm tabular-nums text-muted-foreground">{early.taken} of {early.limit} early spots taken</p>
        </>
      )}
    </div>
  );
}

/** Free and Pro (the one paid pass), in INR. Browsable without signing in. */
function PricingPlans() {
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
  const checkoutLink = `/checkout?plan=${SOLD_PLAN}&interval=month&currency=${currency}`;
  const to = session ? checkoutLink : `/signin?next=${encodeURIComponent(checkoutLink)}`;
  const n = (v: number) => v.toLocaleString('en-IN');
  const total = p?.credits ?? planCredits.basic;
  const days = p?.validity_days ?? 30;
  const cost = (key: string) => p?.per_action.find((x) => x.key === key)?.credits;
  const ledger = EXAMPLE.flatMap((e) => { const c = cost(e.key); return c === undefined ? [] : [{ ...e, c, sum: c * e.count }]; });
  const spent = ledger.reduce((t, r) => t + r.sum, 0);

  const compare: [string, React.ReactNode, React.ReactNode][] = [
    ['Search and filter every indexed job', <Tick />, <Tick />],
    ['Pipeline and follow-up reminders on every device', <Tick />, <Tick />],
    ['Autofill in the browser extension', <Tick />, <Tick />],
    ['Export your data any time', <Tick />, <Tick />],
    ['AI credits', `${n(planCredits.free)} a month`, `${n(total)} for ${days} days`],
    ['Match scores, tailored resumes, drafts and answers', 'Only what your credits cover', 'Across all your credits'],
  ];

  return (
    <Page width="wide">
      <header className="max-w-3xl">
        <p className="text-sm font-medium text-muted-foreground">Pricing</p>
        <h1 className="mt-2 text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">One application for everything.</h1>
        <p className="mt-4 max-w-prose text-base text-muted-foreground">
          Find the job, score your fit, tailor the resume, draft the letter, fill the form and track what happens next, in one place.
          Searching, tracking and autofill are free. AI is paid for by credits, and Pro is one payment with no subscription.
        </p>
      </header>

      <div className="mt-10 grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="flex flex-col gap-6">
        <section aria-label="Pro" className="flex flex-col rounded-md border border-border-strong bg-card p-6 sm:p-8">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-foreground">Pro</h2>
            {onPro && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Current plan</span>}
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
          <ul className="mt-6 space-y-2 border-t border-border pt-5 text-sm text-muted-foreground">
            <li className="flex gap-2"><ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />Paid securely through Razorpay (UPI, cards, netbanking). We never see or store your card.</li>
            <li className="flex gap-2"><Receipt aria-hidden="true" className="mt-0.5 size-4 shrink-0" />The price is the whole amount, and every payment comes with a receipt.</li>
          </ul>
        </section>
          {p && ledger.length > 0 && (
            <section aria-labelledby="example" className="rounded-md border border-border bg-card p-6 sm:p-8">
              <h2 id="example" className="text-lg font-semibold text-foreground">One job search, start to finish</h2>
              <p className="mt-1 text-sm text-muted-foreground">A realistic month of applying, at the costs above.</p>
              <table className="mt-4 w-full text-sm">
                <caption className="sr-only">Credits spent in one example job search</caption>
                <tbody className="divide-y divide-dashed divide-border">
                  {ledger.map((r) => (
                    <tr key={r.key}>
                      <th scope="row" className="py-2 pr-3 text-left font-normal text-foreground">
                        {r.count} {r.noun[r.count === 1 ? 0 : 1]}
                        <span className="block text-xs text-muted-foreground tabular-nums">{r.count} &times; {unit(r.c)}</span>
                      </th>
                      <td className="whitespace-nowrap py-2 text-right tabular-nums text-foreground">{unit(r.sum)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-border-strong">
                  <tr>
                    <th scope="row" className="pt-3 pr-3 text-left font-medium text-foreground">Total</th>
                    <td className="whitespace-nowrap pt-3 text-right font-medium tabular-nums text-foreground">{unit(spent)}</td>
                  </tr>
                  <tr>
                    <th scope="row" className="pt-1 pr-3 text-left font-normal text-muted-foreground">Left over</th>
                    <td className="whitespace-nowrap pt-1 text-right tabular-nums text-muted-foreground">{unit(Math.max(0, total - spent))}</td>
                  </tr>
                </tfoot>
              </table>
              <p className="mt-4 text-sm text-muted-foreground">That is about {creditCount(spent)} of your {n(total)} credits. Everything in Free stays free: searching, filtering, tracking and autofill rules.</p>
            </section>
          )}
        </div>

        <section aria-labelledby="credits" className="rounded-md border border-border bg-card p-6 sm:p-8">
          <h2 id="credits" className="text-lg font-semibold text-foreground">What each action costs</h2>
          <p className="mt-1 text-sm text-muted-foreground">Each AI action spends credits from one pool of {n(total)}. A failed request spends nothing.</p>
          {p ? (
            <table className="mt-4 w-full text-sm">
              <caption className="sr-only">Credits spent by each AI action, and about how many fit in {n(total)}</caption>
              <thead>
                <tr className="border-b border-border text-left text-muted-foreground">
                  <th scope="col" className="py-2 pr-3 font-medium">Action</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Cost</th>
                  <th scope="col" className="py-2 pl-3 text-right font-medium">From {n(total)}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {p.per_action.map((x) => (
                  <tr key={x.key} className="align-top">
                    <th scope="row" className="py-3 pr-3 text-left font-normal">
                      <span className="text-foreground">{x.label}</span>
                      <span className="mt-0.5 block text-muted-foreground">{x.description}</span>
                    </th>
                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums text-foreground">{unit(x.credits)}</td>
                    <td className="whitespace-nowrap py-3 pl-3 text-right tabular-nums text-muted-foreground">about {n(Math.floor(total / x.credits + 1e-9))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p role={pricing.isLoading ? 'status' : undefined} className="mt-4 text-sm text-muted-foreground">
              {pricing.isLoading ? 'Loading the credit costs.' : 'The credit costs could not be loaded right now.'} <Link to="/help/ai-credits" className={a}>AI credits and limits</Link> lists them.
            </p>
          )}
          <p className="mt-4 text-xs text-muted-foreground">Each figure is if you spend every credit on that one thing; in practice you mix. <Link to="/help/ai-credits" className={a}>AI credits and limits</Link></p>
        </section>
      </div>

      {USD_BILLING_ENABLED ? (
        <SegmentedControl<Currency> ariaLabel="Currency" className="mt-4" value={currency} onChange={pickCurrency} options={[{ value: 'INR', label: '₹ INR' }, { value: 'USD', label: '$ USD' }]} />
      ) : (
        <p className="mt-4 max-w-prose text-sm text-muted-foreground">Priced in rupees for everyone. Cards from outside India work.</p>
      )}

      <Section title="Free and Pro, side by side" id="compare">
        <div className="overflow-hidden rounded-md border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-muted-foreground">
                <th scope="col" className="px-4 py-3 font-medium"><span className="sr-only">Feature</span></th>
                <th scope="col" className="w-28 px-3 py-3 font-medium sm:w-44">Free</th>
                <th scope="col" className="w-28 px-3 py-3 font-medium text-foreground sm:w-44">Pro</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {compare.map(([label, free, pro]) => (
                <tr key={label}>
                  <th scope="row" className="px-4 py-3 text-left font-normal text-foreground">{label}</th>
                  <td className="px-3 py-3 text-muted-foreground">{free}</td>
                  <td className="px-3 py-3 text-foreground">{pro}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!session && <p className="mt-3 text-sm text-muted-foreground">Free needs no card. <Link to="/signin" className={a}>Create a free account</Link>.</p>}
      </Section>

      <div className="mt-10 flex items-start gap-3 rounded-md border border-border p-4 text-sm">
        <Gift aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <p className="text-muted-foreground"><span className="text-foreground">Bring a friend.</span> When someone signs up through your invite link, you each get 20 bonus AI credits that last 60 days. You can earn up to 50 credits from invites in total. Find your link in <Link to="/account" className={a}>Account</Link>.</p>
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
