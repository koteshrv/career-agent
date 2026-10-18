import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import { Page, PageHeader } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { CreditMeter } from '../../components/billing/CreditMeter';
import { safeNext } from '../../components/auth/next';
import { useAuth } from '../../context/AuthContext';
import { ApiError, saas, type CheckoutOrder } from '../../lib/saas/client';
import { allowanceSummary, billableCurrency, formatPrice, gstOn, offeredPrices, planById, withGst } from '../../lib/saas/plans';
import { useAllowances, usePlanCatalogue } from '../../lib/saas/hooks';
import type { BillingInterval, Currency } from '../../lib/saas/types';
import { getInitialCurrency } from '../../lib/geoPricing';

const pro = planById('pro');
const RAZORPAY_JS = 'https://checkout.razorpay.com/v1/checkout.js';

interface RazorpayResponse { razorpay_payment_id: string; razorpay_order_id?: string; razorpay_subscription_id?: string; razorpay_signature: string }
interface RazorpayInstance { open(): void; on(event: 'payment.failed', cb: (r: { error?: { description?: string } }) => void): void }
type RazorpayCtor = new (options: Record<string, unknown>) => RazorpayInstance;

// Loaded on demand, only from this page, once per page load.
let razorpayScript: Promise<RazorpayCtor> | null = null;
function loadRazorpay(): Promise<RazorpayCtor> {
  const w = window as unknown as { Razorpay?: RazorpayCtor };
  if (w.Razorpay) return Promise.resolve(w.Razorpay);
  razorpayScript ??= new Promise<RazorpayCtor>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = RAZORPAY_JS;
    s.async = true;
    s.onload = () => (w.Razorpay ? resolve(w.Razorpay) : reject(new Error('load')));
    s.onerror = () => { razorpayScript = null; s.remove(); reject(new Error('load')); };
    document.head.appendChild(s);
  });
  return razorpayScript;
}

type Step =
  | { kind: 'idle' }
  | { kind: 'working'; message: string }
  | { kind: 'mock'; order: CheckoutOrder }
  | { kind: 'dismissed' }
  | { kind: 'error'; message: string }
  // Paid and verified, but the API has not made the account Pro yet (the subscription is still being activated).
  | { kind: 'activating'; slow: boolean; paymentId: string }
  | { kind: 'done' };

const POLL_MS = 3_000;
const POLL_FOR_MS = 60_000;

const NETWORK = 'We could not reach the payment server. Check your connection and try again. You have not been charged.';
const errorMessage = (e: unknown) => (e instanceof ApiError ? e.message : NETWORK);
const fmtDate = (d: Date) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

function renewalDate(interval: BillingInterval) {
  const d = new Date();
  d.setMonth(d.getMonth() + (interval === 'quarter' ? 3 : 1));
  return d;
}
const LABEL: Record<BillingInterval, string> = { month: 'Monthly', quarter: 'Every 3 months' };

/** Order summary and payment for Pro. Razorpay Checkout.js for INR, a hosted page when the server returns one. */
export function Checkout() {
  const { session, loading, setSession, refresh } = useAuth();
  const [params] = useSearchParams();
  const location = useLocation();
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const isPro = session?.subscription.plan === 'pro';

  // While activating, re-read the session every 3 s for up to a minute. getSession, not refresh(): a failed
  // poll must not sign the user out of this page.
  const polling = step.kind === 'activating' && !step.slow && !isPro;
  useEffect(() => {
    if (!polling) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started >= POLL_FOR_MS) {
        clearInterval(timer);
        setStep((s) => (s.kind === 'activating' ? { ...s, slow: true } : s));
        return;
      }
      saas().getSession().then(setSession, () => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [polling, setSession]);

  const catalogue = usePlanCatalogue();
  const allowances = useAllowances();
  const qc = params.get('currency');
  const currency: Currency = billableCurrency(qc === 'INR' || qc === 'USD' ? qc : getInitialCurrency().currency);
  const next = safeNext(params.get('next'), '/jobs');
  // Only what the API sells: a 3-month link against an API without it (or an old yearly link) becomes monthly.
  const offered = offeredPrices(catalogue.data, currency);
  const interval: BillingInterval = params.get('interval') === 'quarter' && offered.some((p) => p.interval === 'quarter') ? 'quarter' : 'month';
  const price = offered.find((p) => p.interval === interval);

  if (loading || catalogue.isLoading) {
    return (
      <Page>
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" /> Loading your account…
        </p>
      </Page>
    );
  }
  if (!session) return <Navigate to={`/signin?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;

  const confirm = async (orderId: string, paymentId: string, signature: string) => {
    setStep({ kind: 'working', message: 'Confirming your payment…' });
    try {
      const confirmed = await saas().confirmCheckout({ orderId, paymentId, signature });
      setSession(confirmed);
      setStep(confirmed.subscription.plan === 'pro' ? { kind: 'done' } : { kind: 'activating', slow: false, paymentId });
    } catch (e) {
      setStep({
        kind: 'error',
        message: `${errorMessage(e)} If money left your account, it will show as Pro within a few minutes or be refunded automatically. Payment reference: ${paymentId}.`,
      });
    }
  };

  const pay = async () => {
    setStep({ kind: 'working', message: 'Creating your order…' });
    let order: CheckoutOrder;
    try {
      order = await saas().createCheckout({ interval, currency });
    } catch (e) {
      // 409: the server says this account already has Pro or a payment is being confirmed (another tab, or a webhook
      // got there first). Once refreshed to Pro, the page shows that instead; otherwise the server's reason shows.
      if (e instanceof ApiError && e.status === 409) { await refresh(); setStep({ kind: 'error', message: e.message }); return; }
      setStep({ kind: 'error', message: errorMessage(e) });
      return;
    }

    if (order.checkoutUrl) {
      setStep({ kind: 'working', message: 'Taking you to the secure payment page…' });
      window.location.assign(order.checkoutUrl);
      return;
    }
    // Inline env check, not SAAS_MOCK: the bundler drops the mock path from real builds.
    if (import.meta.env.VITE_SAAS_MOCK === '1') { setStep({ kind: 'mock', order }); return; }

    setStep({ kind: 'working', message: 'Opening Razorpay…' });
    let Razorpay: RazorpayCtor;
    try {
      Razorpay = await loadRazorpay();
    } catch {
      setStep({ kind: 'error', message: 'Razorpay did not load. A content blocker or a network problem may be stopping it. You have not been charged.' });
      return;
    }
    const isSubscription = order.orderId.startsWith('sub_');
    const rzp = new Razorpay({
      key: order.keyId,
      ...(isSubscription ? { subscription_id: order.orderId } : { order_id: order.orderId, amount: order.amount, currency: order.currency }),
      name: 'CareerAgent',
      description: `Pro, billed ${interval === 'quarter' ? 'every 3 months' : 'monthly'}`,
      prefill: { email: session.user.email, name: session.user.name ?? undefined },
      handler: (r: RazorpayResponse) => void confirm(order.orderId, r.razorpay_payment_id, r.razorpay_signature),
      modal: { ondismiss: () => setStep((s) => (s.kind === 'working' ? { kind: 'dismissed' } : s)) },
    });
    rzp.on('payment.failed', (r) =>
      setStep({ kind: 'error', message: `The payment did not go through${r.error?.description ? `: ${r.error.description}` : '.'} You can try again or use another method.` })
    );
    setStep({ kind: 'working', message: 'Complete the payment in the Razorpay window.' });
    rzp.open();
  };

  const sub = session.subscription;
  const alreadyPro = sub.plan === 'pro' && (sub.status === 'active' || sub.status === 'trialing' || sub.status === 'past_due');

  if (step.kind === 'activating' && !isPro) {
    return (
      <Page>
        <div role="status" className="rounded-md border border-border bg-card p-6">
          <Loader2 aria-hidden="true" className="size-8 animate-spin text-muted-foreground" />
          <h1 className="mt-3 text-2xl font-semibold tracking-tight text-foreground">Payment received, activating…</h1>
          <p className="mt-1 text-sm text-muted-foreground">This usually takes a few seconds. Pro switches on by itself; you can leave this page.</p>
          {step.slow && (
            <p className="mt-3 text-sm text-foreground">
              This is taking longer than usual. We will email a receipt to {session.user.email}, and Pro turns on as soon as the payment is
              confirmed. You do not need to pay again. Payment reference: {step.paymentId}.
            </p>
          )}
          <div className="mt-6 flex flex-wrap gap-2">
            <Button asChild><Link to="/account/billing">Billing and invoices</Link></Button>
          </div>
        </div>
      </Page>
    );
  }

  if (step.kind === 'done' || step.kind === 'activating') {
    return (
      <Page>
        <div role="status" className="rounded-md border border-border bg-card p-6">
          <CheckCircle2 aria-hidden="true" className="size-8 text-success" />
          <h1 className="mt-3 text-2xl font-semibold tracking-tight text-foreground">You are on Pro</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Payment received. A receipt is on its way to {session.user.email}
            {sub.currentPeriodEnd ? `, and Pro renews on ${fmtDate(new Date(sub.currentPeriodEnd))}` : ''}.
          </p>
          <CreditMeter usage={session.usage} className="mt-5 max-w-sm" />
          <h2 className="mt-6 text-sm font-semibold text-foreground">What to do next</h2>
          <ul className="mt-2 space-y-1.5 text-sm text-muted-foreground">
            <li>Open any job and choose Evaluate to get a match score and fit summary.</li>
            <li>Draft a cover letter or application answers from the Drafts page.</li>
            <li>Fill your profile from your resume in one step on the Profile page.</li>
          </ul>
          <div className="mt-6 flex flex-wrap gap-2">
            <Button asChild variant="primary"><Link to={next}>{next === '/jobs' ? 'Go to jobs' : 'Continue where you left off'}</Link></Button>
            <Button asChild><Link to="/account/billing">Billing and invoices</Link></Button>
          </div>
        </div>
      </Page>
    );
  }

  if (alreadyPro) {
    return (
      <Page>
        <PageHeader title="You already have Pro" description="There is nothing to pay. Manage your plan, payment method and invoices from billing." />
        <CreditMeter usage={session.usage} className="max-w-sm" />
        <div className="mt-6 flex flex-wrap gap-2">
          <Button asChild variant="primary"><Link to="/account/billing">Manage billing</Link></Button>
          <Button asChild><Link to={next}>Go back</Link></Button>
        </div>
      </Page>
    );
  }

  if (!price) {
    return (
      <Page>
        <PageHeader title="Checkout" description="That plan and currency combination is not available." />
        <Button asChild><Link to="/pricing">See pricing</Link></Button>
      </Page>
    );
  }

  const busy = step.kind === 'working';
  // INR prices exclude GST: show the base, the 18% and what is charged.
  const inr = currency === 'INR';
  const total = inr ? { ...price, amount: withGst(price.amount) } : price;
  const otherInterval: BillingInterval = interval === 'quarter' ? 'month' : 'quarter';
  const canSwitch = offered.some((p) => p.interval === otherInterval);
  const switchHref = `/checkout?${new URLSearchParams({ ...Object.fromEntries(params), interval: otherInterval, currency })}`;

  return (
    <Page>
      <PageHeader title="Upgrade to Pro" description={`Signed in as ${session.user.email}.`} />

      <section aria-labelledby="summary-title" className="rounded-md border border-border bg-card p-6">
        <h2 id="summary-title" className="text-lg font-semibold text-foreground">Order summary</h2>
        <dl className="mt-4 divide-y divide-border text-sm">
          <div className="flex justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">Plan</dt>
            <dd className="text-right text-foreground">CareerAgent Pro · {allowances ? allowanceSummary(allowances.pro) : `${pro.credits} AI credits a month`}</dd>
          </div>
          <div className="flex justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">Billing</dt>
            <dd className="text-right text-foreground">
              {LABEL[interval]}{' '}
              {!busy && canSwitch && (
                <Link to={switchHref} replace className="ml-1 text-muted-foreground underline underline-offset-4 decoration-border-strong hover:text-foreground">
                  Switch to {LABEL[otherInterval].toLowerCase()}
                </Link>
              )}
            </dd>
          </div>
          <div className="flex justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">Renews on</dt>
            <dd className="text-foreground">{fmtDate(renewalDate(interval))}</dd>
          </div>
          {inr && (
            <>
              <div className="flex justify-between gap-4 py-2.5">
                <dt className="text-muted-foreground">Price</dt>
                <dd className="tabular-nums text-foreground">{formatPrice(price)}</dd>
              </div>
              <div className="flex justify-between gap-4 py-2.5">
                <dt className="text-muted-foreground">GST (18%)</dt>
                <dd className="tabular-nums text-foreground">{formatPrice({ ...price, amount: gstOn(price.amount) })}</dd>
              </div>
            </>
          )}
          <div className="flex items-baseline justify-between gap-4 py-3">
            <dt className="font-medium text-foreground">Due today</dt>
            <dd className="text-2xl font-semibold tabular-nums text-foreground">{formatPrice(total)}</dd>
          </div>
        </dl>
        <p className="mt-2 text-sm text-muted-foreground">
          {inr
            ? '18% GST is added to the price. A GST invoice is emailed after payment.'
            : 'Taxes may be added at payment depending on where you live. An invoice is emailed after payment.'}{' '}
          Renews automatically at the same price{inr ? ' plus GST' : ''} until you cancel; cancel any time from Account › Billing.
        </p>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          <Button variant="primary" size="lg" onClick={() => void pay()} disabled={busy || step.kind === 'mock'} className="sm:min-w-56">
            {busy && <Loader2 aria-hidden="true" className="animate-spin" />}
            {currency === 'INR' ? 'Pay with Razorpay' : 'Continue to payment'}
          </Button>
          <Button asChild variant="ghost"><Link to="/pricing">Back to pricing</Link></Button>
        </div>
        <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
          <ShieldCheck aria-hidden="true" className="size-3.5" />
          {currency === 'INR' ? 'UPI, cards, net banking and wallets via Razorpay.' : 'Cards via our payment provider.'} We never see your card details.
        </p>

        <div aria-live="polite" role="status" className="empty:hidden mt-4">
          {step.kind === 'working' && <p className="text-sm text-muted-foreground">{step.message}</p>}
          {step.kind === 'dismissed' && <p className="text-sm text-muted-foreground">Payment window closed. You have not been charged; pay whenever you are ready.</p>}
        </div>
        <div aria-live="assertive" className="empty:hidden mt-4">
          {step.kind === 'error' && (
            <p role="alert" className="rounded-xs border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{step.message}</p>
          )}
        </div>

        {import.meta.env.VITE_SAAS_MOCK === '1' && step.kind === 'mock' && (
          <div className="mt-4 rounded-xs border border-warning/40 bg-warning-soft p-4 text-sm">
            <p className="font-medium text-foreground">Test mode</p>
            <p className="mt-1 text-muted-foreground">No real payment is taken. Simulate a successful {formatPrice(total)} payment to switch this account to Pro.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="primary" size="sm" onClick={() => void confirm(step.order.orderId, `pay_mock_${Date.now()}`, 'mock_signature')}>
                Simulate successful payment
              </Button>
              <Button size="sm" onClick={() => setStep({ kind: 'dismissed' })}>Cancel</Button>
            </div>
          </div>
        )}
      </section>
    </Page>
  );
}
