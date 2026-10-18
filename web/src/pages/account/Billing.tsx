import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, Download } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { saas, type Invoice } from '../../lib/saas/client';
import { PER, PERIOD, formatPrice, planById, planName, priceFor } from '../../lib/saas/plans';
import { usePlanCredits } from '../../lib/saas/hooks';
import type { Session } from '../../lib/saas/types';
import { Page, PageHeader, Section } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { Chip } from '../../components/ui/chip';
import { useToast } from '../../components/ui/toast';
import { PlanBadge } from '../../components/billing/PlanBadge';
import { CreditMeter } from '../../components/billing/CreditMeter';
import { formatDate } from '../../components/account/format';

// ponytail: placeholder inbox, confirm the real billing address before launch.
const BILLING_EMAIL = 'support@careeragent.fyi';

const money = (amount: number, currency: Invoice['currency']) =>
  new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', { style: 'currency', currency }).format(amount);

const INVOICE_STATUS: Partial<Record<string, { label: string; tone: 'good' | 'warn' | 'neutral' }>> = {
  paid: { label: 'Paid', tone: 'good' },
  open: { label: 'Due', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'warn' },
  refunded: { label: 'Refunded', tone: 'neutral' },
};
// A status the API added after this build still renders, as itself.
const invoiceStatus = (status: string) => INVOICE_STATUS[status] ?? { label: status || 'Unknown', tone: 'neutral' as const };

/** One line on where the subscription stands, in words. */
function statusLine({ subscription: s }: Session): { label: string; tone: 'good' | 'warn' | 'neutral'; detail: string } {
  const end = formatDate(s.currentPeriodEnd);
  const name = planName(s.plan);
  if (s.plan === 'free' || s.status === 'none') return { label: 'Free', tone: 'neutral', detail: 'No subscription. Everything that does not use AI stays free.' };
  if (s.status === 'past_due') return { label: 'Payment failed', tone: 'warn', detail: 'We could not charge your last renewal.' };
  if (s.status === 'canceled') return { label: 'Canceled', tone: 'neutral', detail: end ? `${name} access until ${end}.` : `${name} has ended.` };
  if (s.once) {
    const what = s.interval === 'quarter' ? `3 months of ${name} end` : `month of ${name} ends`;
    return { label: 'One-time', tone: 'neutral', detail: `Your ${what} on ${end}. Pay again to continue.` };
  }
  if (s.nextPlan) return { label: 'Switching', tone: 'neutral', detail: `${name} until ${end}, then ${planName(s.nextPlan)} starts and renews monthly.` };
  if (s.cancelAtPeriodEnd) return { label: 'Ends soon', tone: 'warn', detail: `${name} ends on ${end}. You will not be charged again. To continue after that, subscribe again.` };
  if (s.status === 'trialing') return { label: 'Trial', tone: 'good', detail: `Trial ends on ${end}, then your plan renews.` };
  return { label: 'Active', tone: 'good', detail: end ? `Renews on ${end}.` : 'Active.' };
}

export function AccountBilling() {
  const { session, setSession } = useAuth();
  const credits = usePlanCredits();
  const toast = useToast();
  const navigate = useNavigate();
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [invoiceError, setInvoiceError] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const signedIn = !!session;

  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    saas()
      .listInvoices()
      .then((list) => live && setInvoices(list))
      .catch((e) => live && setInvoiceError(e instanceof Error ? e.message : 'Could not load invoices.'));
    return () => {
      live = false;
    };
  }, [signedIn]);

  if (!session) return null; // RequireAuth in App.tsx handles loading and signed-out
  const sub = session.subscription;
  const paid = sub.plan !== 'free' && sub.status !== 'none';
  const name = planName(sub.plan);
  const status = statusLine(session);
  const currency = sub.currency ?? 'INR';
  // A yearly subscription (no longer sold) has no display price: it reads "Every year".
  const current = sub.interval && sub.interval !== 'year' ? priceFor(planById(sub.plan), currency, sub.interval) : undefined;
  const checkout = (interval: string, plan = sub.plan === 'free' ? 'pro' : sub.plan) =>
    `/checkout?plan=${plan}&interval=${interval}&currency=${currency}&next=${encodeURIComponent('/account/billing')}`;
  // The API cancels a past_due subscription now (its period was not paid), so the user can pay for a new one.
  const pastDue = sub.status === 'past_due';

  const cancel = async () => {
    setBusy(true);
    try {
      setSession(await saas().cancelSubscription());
      setConfirmCancel(false);
      if (pastDue) {
        navigate(checkout(sub.interval === 'quarter' ? 'quarter' : 'month'));
        return;
      }
      toast(`Subscription canceled. ${name} stays on until the end of the period.`, 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Something went wrong. Try again.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page>
      <PageHeader
        title="Billing"
        description={
          <>
            Plan, payments and invoices. <Link to="/account" className="underline underline-offset-4 decoration-border-strong hover:decoration-foreground">Back to account</Link>
          </>
        }
      />

      <Section id="plan" title="Current plan" panel actions={<PlanBadge plan={paid ? sub.plan : 'free'} />}>
        <div className="flex flex-wrap items-center gap-2" aria-live="polite">
          <Chip tone={status.tone} size="sm">{status.label}</Chip>
          <p className="text-sm text-foreground">{status.detail}</p>
        </div>

        {sub.status === 'past_due' && (
          <div role="alert" className="mt-4 flex gap-3 rounded-md border border-destructive/40 p-4">
            <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">Update your payment to keep {name}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">
                Razorpay has emailed you a link to retry the payment or change the payment method; it also retries the charge by itself. AI features pause if
                the payment does not go through. Your local data and free features are not affected.
              </p>
              <Button variant="primary" size="sm" className="mt-3" onClick={() => setConfirmCancel(true)} disabled={busy}>
                Cancel and subscribe again
              </Button>
            </div>
          </div>
        )}

        {paid && (
          <>
            <dl className="mt-4 divide-y divide-border border-y border-border text-sm">
              <div className="flex justify-between gap-4 py-3">
                <dt className="text-muted-foreground">Billed</dt>
                <dd className="text-foreground text-right">
                  {sub.once
                    ? `One-time, ends ${formatDate(sub.currentPeriodEnd)}${current && sub.interval ? ` (${formatPrice(current)} for ${sub.interval === 'quarter' ? '3 months' : `1 ${PERIOD[sub.interval]}`})` : ''}`
                    : current && sub.interval ? `${formatPrice(current)} ${PER[sub.interval]}` : sub.interval ? `Every ${sub.interval}` : 'Not set'}
                </dd>
              </div>
              <div className="flex justify-between gap-4 py-3">
                <dt className="text-muted-foreground">{sub.cancelAtPeriodEnd || sub.status === 'canceled' ? 'Access until' : 'Next renewal'}</dt>
                <dd className="text-foreground text-right">{formatDate(sub.currentPeriodEnd) || 'Not set'}</dd>
              </div>
              {sub.provider && (
                <div className="flex justify-between gap-4 py-3">
                  <dt className="text-muted-foreground">Paid with</dt>
                  <dd className="text-foreground text-right">{sub.provider === 'razorpay' ? 'Razorpay (UPI or card)' : 'Stripe (card)'}</dd>
                </div>
              )}
            </dl>
            <CreditMeter usage={session.usage} className="mt-4" />
          </>
        )}

        <div className="mt-5 flex flex-wrap gap-2">
          {!paid ? (
            <Button asChild variant="primary">
              <Link to="/pricing">{sub.status === 'canceled' || sub.cancelAtPeriodEnd ? 'Subscribe again' : 'See plans'}</Link>
            </Button>
          ) : pastDue || sub.status === 'canceled' ? null : (
            <>
              {/* Up now (Basic's unused days are credited back once Pro is paid); down at renewal. */}
              {sub.plan === 'basic' && (
                <Button asChild variant="primary"><Link to={checkout('month', 'pro')}>Upgrade to Pro</Link></Button>
              )}
              {sub.plan === 'pro' && !sub.nextPlan && (!sub.cancelAtPeriodEnd || sub.once) && (
                <Button asChild><Link to={checkout('month', 'basic')}>{sub.once ? 'Continue on Basic when it ends' : 'Switch to Basic at renewal'}</Link></Button>
              )}
              {/* No resume: Razorpay cannot undo a cancellation. A one-time payment has nothing to cancel. */}
              {!sub.once && !sub.cancelAtPeriodEnd && (
                <Button variant="danger" onClick={() => setConfirmCancel(true)} disabled={busy}>
                  Cancel subscription
                </Button>
              )}
            </>
          )}
        </div>
      </Section>

      <Section id="invoices" title="Invoices">
        {invoiceError ? (
          <p role="alert" className="text-sm text-destructive">{invoiceError}</p>
        ) : invoices === null ? (
          <p role="status" className="text-sm text-muted-foreground">Loading invoices</p>
        ) : invoices.length === 0 ? (
          <p className="text-sm text-muted-foreground">No invoices yet. They appear here after your first payment.</p>
        ) : (
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <caption className="sr-only">Your invoices, newest first</caption>
              <thead className="bg-muted/50 text-left text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium">Date</th>
                  <th scope="col" className="px-4 py-2.5 font-medium text-right">Amount</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                  <th scope="col" className="px-4 py-2.5 font-medium text-right"><span className="sr-only">Download</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td className="px-4 py-3 whitespace-nowrap text-foreground">{formatDate(inv.date)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-right tabular-nums text-foreground">{money(inv.amount, inv.currency)}</td>
                    <td className="px-4 py-3"><Chip size="sm" tone={invoiceStatus(inv.status).tone}>{invoiceStatus(inv.status).label}</Chip></td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {inv.url ? (
                        <a href={inv.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-medium text-foreground underline underline-offset-4 decoration-border-strong hover:decoration-foreground">
                          <Download className="size-4" aria-hidden="true" />
                          PDF<span className="sr-only"> invoice for {formatDate(inv.date)}</span>
                        </a>
                      ) : (
                        <span className="text-muted-foreground">Not ready</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-4 text-sm text-muted-foreground max-w-prose">
          A receipt for each payment is listed here and emailed to you; the amount is the whole price you paid. Questions about a payment? Email{' '}
          <a className="underline underline-offset-4" href={`mailto:${BILLING_EMAIL}`}>{BILLING_EMAIL}</a> from your account email.
        </p>
      </Section>

      <Dialog
        open={confirmCancel}
        onClose={() => !busy && setConfirmCancel(false)}
        dismissible={!busy}
        title={pastDue ? 'Cancel and subscribe again?' : `Cancel ${name}?`}
        description={
          pastDue
            ? 'This subscription ends now and Razorpay stops retrying it. Then you pay for a new one at checkout.'
            : `You will not be charged again. ${name} stays on until ${formatDate(sub.currentPeriodEnd) || 'the end of this period'}.`
        }
        size="sm"
        footer={
          <>
            <Button onClick={() => setConfirmCancel(false)} disabled={busy}>{pastDue ? 'Keep it' : `Keep ${name}`}</Button>
            <Button variant="danger" onClick={() => void cancel()} disabled={busy}>
              {busy ? 'Canceling' : pastDue ? 'Cancel and subscribe again' : 'Cancel subscription'}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          <div>
            <p className="font-medium text-foreground">After that you keep</p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">
              <li>Job search, filters, pipeline and follow-ups</li>
              <li>Your profile, drafts and saved AI results</li>
              <li>Extension autofill</li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-foreground">You lose</p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">
              <li>{name}'s {credits[sub.plan].toLocaleString('en-IN')} AI credits a month (Free's {credits.free} apply again)</li>
              {sub.plan === 'pro' && <li>Background matching and match alerts</li>}
            </ul>
          </div>
          {!pastDue && (
            <p className="text-muted-foreground">
              You keep {name} until {formatDate(sub.currentPeriodEnd) || 'the end of this period'}. To continue after that, subscribe again.
            </p>
          )}
        </div>
      </Dialog>
    </Page>
  );
}
