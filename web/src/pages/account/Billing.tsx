import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, Download } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { saas, type Invoice } from '../../lib/saas/client';
import { formatPrice, planById, priceFor } from '../../lib/saas/plans';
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
const BILLING_EMAIL = 'billing@careeragent.fyi';

const money = (amount: number, currency: Invoice['currency']) =>
  new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', { style: 'currency', currency }).format(amount);

const INVOICE_STATUS: Record<Invoice['status'], { label: string; tone: 'good' | 'warn' | 'neutral' }> = {
  paid: { label: 'Paid', tone: 'good' },
  open: { label: 'Due', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'warn' },
};

/** One line on where the subscription stands, in words. */
function statusLine({ subscription: s }: Session): { label: string; tone: 'good' | 'warn' | 'neutral'; detail: string } {
  const end = formatDate(s.currentPeriodEnd);
  if (s.plan === 'free' || s.status === 'none') return { label: 'Free', tone: 'neutral', detail: 'No subscription. Everything that does not use AI stays free.' };
  if (s.status === 'past_due') return { label: 'Payment failed', tone: 'warn', detail: 'We could not charge your last renewal.' };
  if (s.status === 'canceled') return { label: 'Canceled', tone: 'neutral', detail: end ? `Pro access until ${end}.` : 'Pro has ended.' };
  if (s.cancelAtPeriodEnd) return { label: 'Ends soon', tone: 'warn', detail: `Pro ends on ${end}. You will not be charged again.` };
  if (s.status === 'trialing') return { label: 'Trial', tone: 'good', detail: `Trial ends on ${end}, then your plan renews.` };
  return { label: 'Active', tone: 'good', detail: end ? `Renews on ${end}.` : 'Active.' };
}

export function AccountBilling() {
  const { session, setSession } = useAuth();
  const toast = useToast();
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [invoiceError, setInvoiceError] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState<'cancel' | 'resume' | null>(null);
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
  const isPro = sub.plan === 'pro' && sub.status !== 'none';
  const status = statusLine(session);
  const currency = sub.currency ?? 'INR';
  const otherInterval = sub.interval === 'year' ? 'month' : 'year';
  const current = sub.interval ? priceFor(planById('pro'), currency, sub.interval) : undefined;
  const other = priceFor(planById('pro'), currency, otherInterval);
  const checkout = (interval: string) => `/checkout?interval=${interval}&currency=${currency}&next=${encodeURIComponent('/account/billing')}`;

  const run = async (kind: 'cancel' | 'resume') => {
    setBusy(kind);
    try {
      setSession(await (kind === 'cancel' ? saas().cancelSubscription() : saas().resumeSubscription()));
      toast(kind === 'cancel' ? 'Subscription canceled. Pro stays on until the end of the period.' : 'Subscription resumed.', 'success');
      setConfirmCancel(false);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Something went wrong. Try again.', 'error');
    } finally {
      setBusy(null);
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

      <Section id="plan" title="Current plan" panel actions={<PlanBadge plan={isPro ? 'pro' : 'free'} />}>
        <div className="flex flex-wrap items-center gap-2" aria-live="polite">
          <Chip tone={status.tone} size="sm">{status.label}</Chip>
          <p className="text-sm text-foreground">{status.detail}</p>
        </div>

        {sub.status === 'past_due' && (
          <div role="alert" className="mt-4 flex gap-3 rounded-md border border-destructive/40 p-4">
            <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">Update your payment to keep Pro</p>
              <p className="mt-0.5 text-sm text-muted-foreground">
                AI features pause if the payment is not fixed. Your local data and free features are not affected.
              </p>
              <Button asChild variant="primary" size="sm" className="mt-3">
                <Link to={checkout(sub.interval ?? 'month')}>Fix payment</Link>
              </Button>
            </div>
          </div>
        )}

        {isPro && (
          <>
            <dl className="mt-4 divide-y divide-border border-y border-border text-sm">
              <div className="flex justify-between gap-4 py-3">
                <dt className="text-muted-foreground">Billed</dt>
                <dd className="text-foreground text-right">
                  {current ? `${formatPrice(current)} a ${sub.interval}` : sub.interval ? `Every ${sub.interval}` : 'Not set'}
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
          {!isPro || sub.status === 'canceled' ? (
            <Button asChild variant="primary">
              <Link to="/pricing">{sub.status === 'canceled' ? 'Subscribe again' : 'Upgrade to Pro'}</Link>
            </Button>
          ) : sub.cancelAtPeriodEnd ? (
            <Button variant="primary" onClick={() => run('resume')} disabled={busy !== null}>
              {busy === 'resume' ? 'Resuming' : 'Resume subscription'}
            </Button>
          ) : (
            <>
              {other && sub.status !== 'past_due' && (
                <Button asChild>
                  <Link to={checkout(otherInterval)}>
                    Switch to {otherInterval === 'year' ? 'yearly' : 'monthly'} ({formatPrice(other)} a {otherInterval})
                  </Link>
                </Button>
              )}
              <Button variant="danger" onClick={() => setConfirmCancel(true)} disabled={busy !== null}>
                Cancel subscription
              </Button>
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
                    <td className="px-4 py-3"><Chip size="sm" tone={INVOICE_STATUS[inv.status].tone}>{INVOICE_STATUS[inv.status].label}</Chip></td>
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
          Prices in INR include 18% GST. Invoices use the name and address you gave at payment. To add a GSTIN or company name to
          future invoices, email <a className="underline underline-offset-4" href={`mailto:${BILLING_EMAIL}`}>{BILLING_EMAIL}</a> from your account
          email before your next renewal.
        </p>
      </Section>

      <Dialog
        open={confirmCancel}
        onClose={() => busy === null && setConfirmCancel(false)}
        dismissible={busy === null}
        title="Cancel Pro?"
        description={`You will not be charged again. Pro stays on until ${formatDate(sub.currentPeriodEnd) || 'the end of this period'}.`}
        size="sm"
        footer={
          <>
            <Button onClick={() => setConfirmCancel(false)} disabled={busy !== null}>Keep Pro</Button>
            <Button variant="danger" onClick={() => run('cancel')} disabled={busy !== null}>
              {busy === 'cancel' ? 'Canceling' : 'Cancel subscription'}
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
              <li>New AI scores and drafts</li>
              <li>Unused AI credits</li>
            </ul>
          </div>
          <p className="text-muted-foreground">You can resume any time before it ends.</p>
        </div>
      </Dialog>
    </Page>
  );
}
