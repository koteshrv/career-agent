import { useEffect, useState } from 'react';
import { Check, Gift, Receipt, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Page, PageHeader, Section } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { SegmentedControl } from '../../components/ui/segmented';
import { useAuth } from '../../context/AuthContext';
import { SOLD_PLAN, USD_BILLING_ENABLED, billableCurrency, formatPrice, offeredPrices } from '../../lib/saas/plans';
import { useCreditWeights, usePlanCatalogue, usePlanCredits } from '../../lib/saas/hooks';
import { credits as creditCount } from '../../lib/saas/limits';
import type { Currency } from '../../lib/saas/types';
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
    a: <>Passes are one payment with no auto-renew, so there is nothing to cancel: your plan runs to the end of the period you paid for, then moves to Free, and nothing is deleted. No refunds once the pass is used; a payment taken twice by mistake is always refunded. Every payment comes with a receipt by email. The price is ₹149 as shown at checkout. No GST is charged. <Link to="/help/billing-and-refunds" className={a}>Billing and refunds</Link> has the details.</>,
  },
  {
    q: 'What if I run out of AI credits?',
    a: <>AI features pause until your credits reset, or you can get Pro if you are on Free. Everything that does not use AI keeps working. See <Link to="/help/ai-credits" className={a}>AI credits and limits</Link>.</>,
  },
];

const WHAT: { key: 'evaluate' | 'tailor' | 'draft' | 'resume_import' | 'answer'; label: string; hint: string }[] = [
  { key: 'evaluate', label: 'Match score', hint: 'your fit and the skills a job still wants' },
  { key: 'tailor', label: 'Tailored resume', hint: 'reworded for one posting, as a PDF' },
  { key: 'draft', label: 'Cover letter or outreach draft', hint: 'grounded in your resume' },
  { key: 'resume_import', label: 'Resume into your profile', hint: 'read once, filled for you' },
  { key: 'answer', label: 'Extension answer', hint: 'one application question answered' },
];

const Tick = () => <Check aria-hidden="true" strokeWidth={2.25} className="size-4 shrink-0 text-success" />;
const Dash = () => <span aria-label="Not included" className="text-muted-foreground">&ndash;</span>;

/** Free and Pro (the one paid pass), in INR. Browsable without signing in. */
function PricingPlans() {
  const { session } = useAuth();
  const catalogue = usePlanCatalogue();
  const credits = usePlanCredits();
  const weights = useCreditWeights();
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
  const proPrice = offeredPrices(catalogue.data, currency)[0];
  const checkoutLink = `/checkout?plan=${SOLD_PLAN}&interval=month&currency=${currency}`;
  const to = session ? checkoutLink : `/signin?next=${encodeURIComponent(checkoutLink)}`;
  const n = (v: number) => v.toLocaleString('en-IN');
  const buys = WHAT.map((w) => ({ ...w, weight: weights[w.key], count: Math.floor(credits.basic / weights[w.key] + 1e-9) }));
  const most = Math.max(1, ...buys.map((b) => b.count));

  const compare: [string, React.ReactNode, React.ReactNode][] = [
    ['Search and filter every indexed job', <Tick />, <Tick />],
    ['Pipeline and follow-up reminders on every device', <Tick />, <Tick />],
    ['Autofill in the browser extension', <Tick />, <Tick />],
    ['Export your data any time', <Tick />, <Tick />],
    ['AI credits', `${n(credits.free)} a month`, proPrice ? `${n(credits.basic)} for 30 days` : <Dash />],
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
        <section aria-label="Pro" className="flex flex-col rounded-md border border-border-strong bg-card p-6 sm:p-8">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-foreground">Pro</h2>
            {onPro && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Current plan</span>}
          </div>
          {proPrice ? (
            <>
              <p className="mt-5 flex flex-wrap items-baseline gap-x-2">
                <span className="text-6xl font-semibold tracking-tight tabular-nums text-foreground">{formatPrice(proPrice)}</span>
                <span className="text-sm text-muted-foreground">once, for 30 days</span>
              </p>
              <p className="mt-3 text-sm text-muted-foreground">
                <span className="text-foreground">{n(credits.basic)} AI credits</span>, on top of everything in Free. No auto-renew, so there is nothing to cancel;
                after 30 days you are back on Free and nothing is deleted.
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
            </>
          ) : (
            <p className="mt-4 text-sm text-muted-foreground">Pro is not on sale right now. Everything in Free keeps working.</p>
          )}
        </section>

        <section aria-labelledby="credits" className="rounded-md border border-border bg-card p-6 sm:p-8">
          <h2 id="credits" className="text-lg font-semibold text-foreground">What {n(credits.basic)} credits buy</h2>
          <p className="mt-1 text-sm text-muted-foreground">Each AI action spends a share of one pool. A failed request spends nothing, and searching, filtering and tracking never count.</p>
          <ul className="mt-5 space-y-4">
            {buys.map((b) => (
              <li key={b.key}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="text-foreground">{b.label}<span className="hidden text-muted-foreground sm:inline"> &middot; {b.hint}</span></span>
                  <span className="shrink-0 tabular-nums text-muted-foreground"><span className="font-medium text-foreground">{n(b.count)}</span> &middot; {creditCount(b.weight)} cr</span>
                </div>
                <div className="mt-1.5 h-1.5 rounded-full bg-muted" aria-hidden="true"><div className="h-full rounded-full bg-foreground/70" style={{ width: `${Math.max(3, (b.count / most) * 100)}%` }} /></div>
              </li>
            ))}
          </ul>
          <p className="mt-5 text-xs text-muted-foreground">Counts are if you spend every credit on that one thing; in practice you mix. <Link to="/help/ai-credits" className={a}>AI credits and limits</Link></p>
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
                  <td className="px-3 py-3 text-foreground">{proPrice ? pro : <Dash />}</td>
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
