import { Link, useLocation } from 'react-router-dom';
import { Check } from 'lucide-react';
import { Dialog } from '../ui/dialog';
import { Button } from '../ui/button';
import { billableCurrency, formatPrice, offeredPrices, planById, planFeatures } from '../../lib/saas/plans';
import { usePlanCatalogue, usePlanCredits } from '../../lib/saas/hooks';
import { clearUpgradeReason, lastUpgradeReason } from '../../lib/saas/ai';
import { getInitialCurrency } from '../../lib/geoPricing';
import { BETA_FREE } from '../../lib/beta';
import { useAuth } from '../../context/AuthContext';
import type { PaidPlan } from '../../lib/saas/types';

/**
 * What the next plan up unlocks and what it costs, with a straight path to checkout: Free sees Basic and Pro, Basic
 * sees Pro. Prices are display-only; the server charges from its own table. `reason` (or the last AI call's 402) says
 * how many credits were needed and are left.
 */
export function UpgradeDialog({ open, onClose: close, reason }: { open: boolean; onClose: () => void; reason?: string }) {
  const location = useLocation();
  const { session } = useAuth();
  const credits = usePlanCredits();
  const catalogue = usePlanCatalogue().data;
  const shown = reason || (open ? lastUpgradeReason() : '');
  const onClose = () => { clearUpgradeReason(); close(); };
  const currency = billableCurrency(getInitialCurrency().currency);
  const next = encodeURIComponent(location.pathname + location.search);
  const monthly = (p: PaidPlan) => offeredPrices(catalogue, currency, p).find((x) => x.interval === 'month');
  // Basic only when the API sells it, and never to someone already on it.
  const options: PaidPlan[] = session?.subscription.plan === 'basic' || !monthly('basic') ? ['pro'] : ['basic', 'pro'];
  const href = (p: PaidPlan) => `/checkout?plan=${p}&interval=month&currency=${currency}&next=${next}`;
  const cta = (p: PaidPlan, primary: boolean) => {
    const m = monthly(p);
    return (
      <Button key={p} asChild variant={primary ? 'primary' : 'secondary'}>
        <Link to={href(p)} onClick={onClose}>{session?.subscription.plan === 'basic' ? 'Upgrade to Pro' : `Get ${planById(p).name}`}{m ? ` for ${formatPrice(m)}/month` : ''}</Link>
      </Button>
    );
  };

  if (BETA_FREE) {
    return (
      <Dialog open={open} onClose={onClose} title="Free during the beta" description="Paid plans will come later."
        footer={<Button asChild variant="ghost"><Link to="/report" onClick={onClose}>Tell us what you would pay for</Link></Button>}>
        <p className="text-sm text-foreground">You can use everything for now.</p>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={options.length === 1 ? 'Upgrade to Pro' : 'More AI with Basic or Pro'}
      description={options.length === 1 ? planById('pro').tagline : 'Basic adds AI credits for the jobs you pick; Pro adds more, and scores new jobs for you.'}
      footer={
        <>
          <Button asChild variant="ghost">
            <Link to={`/pricing?next=${next}`} onClick={onClose}>Compare plans</Link>
          </Button>
          {options.map((p) => cta(p, p === 'pro'))}
        </>
      }
    >
      {shown && <p role="status" className="mb-4 rounded-md bg-muted px-3 py-2 text-sm text-foreground">{shown}</p>}
      <div className={options.length > 1 ? 'grid gap-5 sm:grid-cols-2' : ''}>
        {options.map((p) => (
          <div key={p}>
            {options.length > 1 && (
              <p className="mb-2 text-sm font-semibold text-foreground">
                {planById(p).name}{monthly(p) ? <span className="font-normal text-muted-foreground"> · {formatPrice(monthly(p)!)} a month</span> : null}
              </p>
            )}
            <ul className="space-y-2 text-sm text-foreground">
              {planFeatures(planById(p), credits[p]).map((f) => (
                <li key={f} className="flex items-start gap-2">
                  <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
                  {f}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="mt-4 text-sm text-muted-foreground">
        {options.includes('pro') && offeredPrices(catalogue, currency).some((x) => x.interval === 'quarter') ? `Pro is also ${formatPrice(offeredPrices(catalogue, currency).find((x) => x.interval === 'quarter')!)} every 3 months. ` : ''}
        Cancel any time; everything outside AI stays free.
      </p>
    </Dialog>
  );
}
