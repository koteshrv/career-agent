import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { track } from '../../lib/track';
import { Check } from 'lucide-react';
import { Dialog } from '../ui/dialog';
import { Button } from '../ui/button';
import { SOLD_PLAN, billableCurrency, formatPrice, offeredPrices, planById, planFeatures } from '../../lib/saas/plans';
import { usePlanCatalogue, usePlanCredits } from '../../lib/saas/hooks';
import { clearUpgradeReason, lastUpgradeReason } from '../../lib/saas/ai';
import { getInitialCurrency } from '../../lib/geoPricing';
import { BETA_FREE } from '../../lib/beta';

/**
 * What Pro unlocks and what it costs, with a straight path to checkout. Prices are display-only; the server charges from its own table. `reason` (or the last AI call's 402) says
 * how many credits were needed and are left.
 */
export function UpgradeDialog({ open, onClose: close, reason }: { open: boolean; onClose: () => void; reason?: string }) {
  const location = useLocation();
  const credits = usePlanCredits();
  const catalogue = usePlanCatalogue().data;
  const shown = reason || (open ? lastUpgradeReason() : '');
  const onClose = () => { clearUpgradeReason(); close(); };
  const currency = billableCurrency(getInitialCurrency().currency);
  const next = encodeURIComponent(location.pathname + location.search);
  const price = offeredPrices(catalogue, currency).find((x) => x.interval === 'month');
  const plan = planById(SOLD_PLAN);
  const href = `/checkout?plan=${SOLD_PLAN}&interval=month&currency=${currency}&next=${next}`;

  useEffect(() => {
    if (open) {
      track('upgrade_view', { source: 'dialog' });
    }
  }, [open]);

  if (BETA_FREE) {
    return (
      <Dialog open={open} onClose={onClose} title="CareerAgent is free" description="Everything is included."
        footer={<Button asChild variant="ghost"><Link to="/report" onClick={onClose}>Report a problem</Link></Button>}>
        <p className="text-sm text-foreground">If something here does not work for you, tell us.</p>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Get Pro"
      description={plan.tagline}
      footer={
        <>
          <Button asChild variant="ghost">
            <Link to={`/pricing?next=${next}`} onClick={onClose}>See what is included</Link>
          </Button>
          <Button asChild variant="primary">
            <Link to={href} onClick={onClose}>Get Pro{price ? ` for ${formatPrice(price)}` : ''}</Link>
          </Button>
        </>
      }
    >
      {shown && (
        <p role="status" className="mb-4 rounded-md bg-muted px-3 py-2 text-sm text-foreground">
          {shown}{' '}
          <Link to="/account#invite-pass" onClick={onClose} className="underline underline-offset-2">Invite a friend for free credits</Link>
        </p>
      )}
      <ul className="space-y-2 text-sm text-foreground">
        {planFeatures(plan, credits.basic).map((f) => (
          <li key={f} className="flex items-start gap-2">
            <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
            {f}
          </li>
        ))}
      </ul>
      <p className="mt-4 text-sm text-muted-foreground">One payment for 30 days, no auto-renew. Everything outside AI stays free.</p>
    </Dialog>
  );
}
