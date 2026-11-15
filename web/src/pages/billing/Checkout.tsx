import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import { Page, PageHeader } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { CreditMeter } from '../../components/billing/CreditMeter';
import { safeNext } from '../../components/auth/next';
import { useAuth } from '../../context/AuthContext';
import { ApiError, saas, type CheckoutOrder } from '../../lib/saas/client';
import { PERIOD, billableCurrency, formatPrice, normalizePlan, offeredPrices, planName } from '../../lib/saas/plans';
import { usePlanCatalogue, usePlanCredits } from '../../lib/saas/hooks';
import { cannotRecur } from '../../lib/saas/limits';
import type { BillingInterval, Currency, PaidPlan, Session } from '../../lib/saas/types';
import { getInitialCurrency } from '../../lib/geoPricing';
import { track } from '../../lib/track';

const RAZORPAY_JS = 'https://checkout.razorpay.com/v1/checkout.js';

interface RazorpayResponse { razorpay_payment_id: string; razorpay_order_id?: string; razorpay_subscription_id?: string; razorpay_signature: string }
interface RazorpayFailure { error?: { description?: string; reason?: string; code?: string } }
interface RazorpayInstance { open(): void; on(event: 'payment.failed', cb: (r: RazorpayFailure) => void): void }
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
  // The card or UPI app cannot auto-renew: offer one payment instead.
  | { kind: 'noRecurring' }
  // Paid and verified, but the API has not switched the account yet (the subscription is still being activated).
  | { kind: 'activating'; slow: boolean; paymentId: string }
  | { kind: 'done' };

const POLL_MS = 3_000;
const POLL_FOR_MS = 60_000;

const NETWORK = 'We could not reach the payment server. Check your connection and try again. You have not been charged.';
const errorMessage = (e: unknown) => (e instanceof ApiError ? e.message : NETWORK);
const fmtDate = (d: Date) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const LABEL: Record<BillingInterval, string> = { month: 'Monthly', quarter: 'Every 3 months' };
const live = (s: Session['subscription']) => s.status === 'active' || s.status === 'trialing' || s.status === 'past_due';

function periodEnd(interval: BillingInterval) {
  const d = new Date();
  d.setMonth(d.getMonth() + (interval === 'quarter' ? 3 : 1));
  return d;
}

/**
 * Order summary and payment for Plus and Pro passes (legacy 'basic' = pro): a subscription through Razorpay Checkout.js (subscription_id), or one
 * payment with no auto-renew (order_id) for cards and UPI apps that cannot hold a mandate. A Plus account buying Pro
 * is the upgrade.
 */
export function Checkout() {
  const { session, loading, setSession, refresh } = useAuth();
  const [params] = useSearchParams();
  const location = useLocation();
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const credits = usePlanCredits();
  const planParam = params.get('plan');
  const plan: PaidPlan = planParam === 'plus' ? 'plus' : 'pro'; // legacy 'basic' maps to 'pro'
  const sub = session?.subscription;
  // Pro choosing Basic: a switch at renewal, not a purchase now.
  const downgrade = false; // ponytail: one paid plan now (API stores 'pro'); the Basic switch-at-renewal flow is gone, delete its branches when convenient
  const [once, setOnce] = useState(!downgrade) // passes only: one payment, no auto-renew;
  const reached = (s: Session | null) => !!s && (downgrade ? s.subscription.nextPlan === plan : normalizePlan(s.subscription.plan) === plan);
  const isDone = reached(session);

  // While activating, re-read the session every 3 s for up to a minute. getSession, not refresh(): a failed
  // poll must not sign the user out of this page.
  const polling = step.kind === 'activating' && !step.slow && !isDone;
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
  const qc = params.get('currency');
  const currency: Currency = billableCurrency(qc === 'INR' || qc === 'USD' ? qc : getInitialCurrency().currency);
  const next = safeNext(params.get('next'), '/jobs');
  // Only what the API sells: a 3-month link against an API without it (or for Basic) becomes monthly.
  const offered = offeredPrices(catalogue.data, currency, plan);
  const interval: BillingInterval = params.get('interval') === 'quarter' && offered.some((p) => p.interval === 'quarter') ? 'quarter' : 'month';
  const price = offered.find((p) => p.interval === interval);
  const name = planName(plan);

  if (loading || catalogue.isLoading) {
    return (
      <Page>
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" /> Loading your account…
        </p>
      </Page>
    );
  }
  if (!session || !sub) return <Navigate to={`/signin?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;

  const confirm = async (orderId: string, paymentId: string, signature: string) => {
    setStep({ kind: 'working', message: 'Confirming your payment…' });
    try {
      const confirmed = await saas().confirmCheckout({ orderId, paymentId, signature });
      setSession(confirmed);
      setStep(reached(confirmed) ? { kind: 'done' } : { kind: 'activating', slow: false, paymentId });
    } catch (e) {
      setStep({
        kind: 'error',
        message: `${errorMessage(e)} If money left your account, your plan switches on within a few minutes or the payment is refunded automatically. Payment reference: ${paymentId}.`,
      });
    }
  };

  const pay = async (wantOnce = once) => {
    const payOnce = wantOnce && !downgrade; // a switch at renewal is always a subscription
    setOnce(payOnce);
    track('payment_start', { plan, interval, currency, mode: payOnce ? 'once' : 'subscription' });
    setStep({ kind: 'working', message: 'Creating your order…' });
    let order: CheckoutOrder;
    try {
      const input = { plan, interval, currency, ...(payOnce ? { mode: 'once' as const } : {}) };
      order = await (downgrade ? saas().changePlan(input) : saas().createCheckout(input));
    } catch (e) {
      // 409: the server says this account already has the plan or a payment is being confirmed (another tab, or a
      // webhook got there first). Once refreshed, the page shows that instead; otherwise the server's reason shows.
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
    // An older API sends no mode: its ids say which (sub_… is a subscription).
    const isSubscription = order.mode ? order.mode === 'subscription' : order.orderId.startsWith('sub_');
    const rzp = new Razorpay({
      key: order.keyId,
      ...(isSubscription ? { subscription_id: order.orderId } : { order_id: order.orderId }),
      name: 'CareerAgent',
      description: isSubscription ? `${name}, billed ${interval === 'quarter' ? 'every 3 months' : 'monthly'}` : `${name}, ${PERIOD[interval]}, no auto-renew`,
      prefill: { email: session.user.email, name: session.user.name ?? undefined },
      handler: (r: RazorpayResponse) => void confirm(order.orderId, r.razorpay_payment_id, r.razorpay_signature),
      modal: { ondismiss: () => setStep((s) => (s.kind === 'working' ? { kind: 'dismissed' } : s)) },
    });
    rzp.on('payment.failed', (r) =>
      setStep(isSubscription && !downgrade && cannotRecur(r)
        ? { kind: 'noRecurring' }
        : { kind: 'error', message: `The payment did not go through${r.error?.description ? `: ${r.error.description}` : '.'} You can try again or use another method.` })
    );
    setStep({ kind: 'working', message: 'Complete the payment in the Razorpay window.' });
    rzp.open();
  };

  const startsOn = downgrade && sub.currentPeriodEnd ? fmtDate(new Date(sub.currentPeriodEnd)) : '';

  if (step.kind === 'activating' && !isDone) {
    return (
      <Page>
        <div role="status" className="rounded-md border border-border bg-card p-6">
          <Loader2 aria-hidden="true" className="size-8 animate-spin text-muted-foreground" />
          <h1 className="mt-3 text-2xl font-semibold tracking-tight text-foreground">{downgrade ? 'Authorised, scheduling…' : 'Payment received, activating…'}</h1>
          <p className="mt-1 text-sm text-muted-foreground">This usually takes a few seconds. {name} switches on by itself; you can leave this page.</p>
          {step.slow && (
            <p className="mt-3 text-sm text-foreground">
              This is taking longer than usual. We will email a receipt to {session.user.email}, and {name} turns on as soon as the payment is
              confirmed. You do not need to pay again. Payment reference: {step.paymentId}.
            </p>
          )}
          <div className="mt-6 flex flex-wrap gap-2">
            <Button asChild><Link to="/account/billing">Billing and receipts</Link></Button>
          </div>
        </div>
      </Page>
    );
  }

  if (step.kind === 'done' || step.kind === 'activating') {
    const end = sub.currentPeriodEnd ? fmtDate(new Date(sub.currentPeriodEnd)) : '';
    return (
      <Page>
        <div role="status" className="rounded-md border border-border bg-card p-6">
          <CheckCircle2 aria-hidden="true" className="size-8 text-success" />
          <h1 className="mt-3 text-2xl font-semibold tracking-tight text-foreground">{downgrade ? `Pro starts on ${end || 'your renewal'}` : `You are on ${name}`}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {downgrade
              ? `Nothing was charged today. The current plan stays on until ${end || 'its period ends'}, then Pro starts at ${price ? formatPrice(price) : 'its price'} a month.`
              : <>Payment received. A receipt is on its way to {session.user.email}
                {end ? (sub.once ? `. ${name} lasts until ${end} and does not renew` : `, and ${name} renews on ${end}`) : ''}.</>}
          </p>
          {!downgrade && <CreditMeter usage={session.usage} className="mt-5 max-w-sm" />}
          {!downgrade && (
            <>
              <h2 className="mt-6 text-sm font-semibold text-foreground">What to do next</h2>
              <ul className="mt-2 space-y-1.5 text-sm text-muted-foreground">
                <li>Open any job and choose Evaluate to get a match score and fit summary.</li>
                <li>Draft a cover letter or application answers from the Drafts page.</li>
                <li>Install the extension to autofill applications and answer questions with your credits.</li>
              </ul>
            </>
          )}
          <div className="mt-6 flex flex-wrap gap-2">
            <Button asChild variant="primary"><Link to={next}>{next === '/jobs' ? 'Go to jobs' : 'Continue where you left off'}</Link></Button>
            <Button asChild><Link to="/account/billing">Billing and receipts</Link></Button>
          </div>
        </div>
      </Page>
    );
  }

  // Already on this plan, or above it without a switch to make, or the switch is already scheduled.
  const scheduled = downgrade && sub.nextPlan === plan;
  const currentNorm = normalizePlan(sub.plan);
  const alreadyOn = live(sub) && (currentNorm === plan || (currentNorm === 'pro' && plan === 'plus'));
  if (alreadyOn || scheduled) {
    return (
      <Page>
        <PageHeader
          title={scheduled ? `Pro starts on ${startsOn}` : `You already have ${planName(sub.plan)}`}
          description={scheduled ? 'Your switch is scheduled. Your current plan stays on until then.' : 'There is nothing to pay. Manage your plan and receipts from billing.'}
        />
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
  const upgrade = currentNorm === 'plus' && plan === 'pro';
  const otherInterval: BillingInterval = interval === 'quarter' ? 'month' : 'quarter';
  const canSwitch = !downgrade && offered.some((p) => p.interval === otherInterval);
  const switchHref = `/checkout?${new URLSearchParams({ ...Object.fromEntries(params), interval: otherInterval, currency })}`;
  const period = PERIOD[interval];
  const payOnceLabel = `Pay once for ${period === 'month' ? '1 month' : period}`;
  const title = downgrade ? 'Switch to Pro at renewal' : upgrade ? 'Upgrade to Pro' : `Get ${name}`;

  return (
    <Page>
      <PageHeader title={title} description={`Signed in as ${session.user.email}.`} />

      <section aria-labelledby="summary-title" className="rounded-md border border-border bg-card p-6">
        <h2 id="summary-title" className="text-lg font-semibold text-foreground">Order summary</h2>
        <dl className="mt-4 divide-y divide-border text-sm">
          <div className="flex justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">Plan</dt>
            <dd className="text-right text-foreground">CareerAgent {name} · {credits[plan].toLocaleString('en-IN')} AI credits a month</dd>
          </div>
          <div className="flex justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">Billing</dt>
            <dd className="text-right text-foreground">
              {once ? `One payment for ${period === 'month' ? '1 month' : period}, no auto-renew` : LABEL[interval]}{' '}
              {!busy && canSwitch && (
                <Link to={switchHref} replace className="ml-1 text-muted-foreground underline underline-offset-4 decoration-border-strong hover:text-foreground">
                  Switch to {once ? (otherInterval === 'month' ? '1 month' : '3 months') : LABEL[otherInterval].toLowerCase()}
                </Link>
              )}
            </dd>
          </div>
          <div className="flex justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">{downgrade ? 'Starts on' : once ? 'Ends on' : 'Renews on'}</dt>
            <dd className="text-foreground">{downgrade ? startsOn : fmtDate(periodEnd(interval))}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-4 py-3">
            <dt className="font-medium text-foreground">{downgrade ? 'Due today' : 'Total'}</dt>
            <dd className="text-2xl font-semibold tabular-nums text-foreground">{formatPrice(downgrade ? { ...price, amount: 0 } : price)}</dd>
          </div>
        </dl>
        <p className="mt-2 text-sm text-muted-foreground">
          {downgrade
            ? `Your current plan stays on until ${startsOn}. Then Pro starts at ${formatPrice(price)} a month and renews until you cancel. You authorise it now; nothing is charged today.`
            : once
              ? `One payment. It does not renew: when it ends on ${fmtDate(periodEnd(interval))} you move to Free, and you can pay again any time.`
              : 'Renews automatically at the same price until you cancel; cancel any time from Account › Billing.'}{' '}
          {!downgrade && 'A receipt is emailed after payment.'}
        </p>
        {upgrade && (
          <p className="mt-2 text-sm text-foreground">Your current plan stops when the higher plan starts, and its unused days are credited back to your payment method.</p>
        )}

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          <Button variant="primary" size="lg" onClick={() => void pay()} disabled={busy || step.kind === 'mock'} className="sm:min-w-56">
            {busy && <Loader2 aria-hidden="true" className="animate-spin" />}
            {downgrade ? 'Authorise with Razorpay' : currency === 'INR' ? `Pay ${formatPrice(price)} with Razorpay` : 'Continue to payment'}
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
          {step.kind === 'noRecurring' && (
            <div role="alert" className="rounded-xs border border-warning/40 bg-warning-soft p-4 text-sm">
              <p className="font-medium text-foreground">This card can’t auto-renew. Pay once for {period === 'month' ? '1 month' : period} instead?</p>
              <p className="mt-1 text-muted-foreground">
                You have not been charged. One payment of {formatPrice(price)} gives you {name} until {fmtDate(periodEnd(interval))}, with no auto-renew.
              </p>
              <Button variant="primary" size="sm" className="mt-3" onClick={() => void pay(true)}>{payOnceLabel}</Button>
            </div>
          )}
        </div>

        {import.meta.env.VITE_SAAS_MOCK === '1' && step.kind === 'mock' && (
          <div className="mt-4 rounded-xs border border-warning/40 bg-warning-soft p-4 text-sm">
            <p className="font-medium text-foreground">Test mode</p>
            <p className="mt-1 text-muted-foreground">No real payment is taken. Simulate a successful {formatPrice(downgrade ? { ...price, amount: 0 } : price)} payment to switch this account.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="primary" size="sm" onClick={() => void confirm(step.order.orderId, `pay_mock_${Date.now()}`, 'mock_signature')}>
                Simulate successful payment
              </Button>
              {!once && !downgrade && (
                <Button size="sm" onClick={() => setStep({ kind: 'noRecurring' })}>Simulate a card that can’t auto-renew</Button>
              )}
              <Button size="sm" onClick={() => setStep({ kind: 'dismissed' })}>Cancel</Button>
            </div>
          </div>
        )}
      </section>
    </Page>
  );
}
