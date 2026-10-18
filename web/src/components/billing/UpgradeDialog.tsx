import { Link, useLocation } from 'react-router-dom';
import { Check } from 'lucide-react';
import { Dialog } from '../ui/dialog';
import { Button } from '../ui/button';
import { billableCurrency, formatPrice, offeredPrices, planById, planFeatures } from '../../lib/saas/plans';
import { useAllowances, usePlanCatalogue } from '../../lib/saas/hooks';
import { clearUpgradeReason, lastUpgradeReason } from '../../lib/saas/ai';
import { getInitialCurrency } from '../../lib/geoPricing';

/**
 * What Pro unlocks and what it costs, with a straight path to checkout. Prices are display-only; the server charges
 * from its own table. `reason` (or the last AI call's 402) says which allowance ran out and when it resets.
 */
export function UpgradeDialog({ open, onClose: close, reason }: { open: boolean; onClose: () => void; reason?: string }) {
  const location = useLocation();
  const allowances = useAllowances();
  const shown = reason || (open ? lastUpgradeReason() : '');
  const onClose = () => { clearUpgradeReason(); close(); };
  const pro = planById('pro');
  const currency = billableCurrency(getInitialCurrency().currency);
  const offered = offeredPrices(usePlanCatalogue().data, currency);
  const monthly = offered.find((p) => p.interval === 'month');
  const quarterly = offered.find((p) => p.interval === 'quarter');
  const gst = currency === 'INR' ? ' + GST' : '';
  const next = encodeURIComponent(location.pathname + location.search);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Upgrade to Pro"
      description={pro.tagline}
      footer={
        <>
          <Button asChild variant="ghost">
            <Link to={`/pricing?next=${next}`} onClick={onClose}>Compare plans</Link>
          </Button>
          <Button asChild variant="primary">
            <Link to={`/checkout?interval=month&currency=${currency}&next=${next}`} onClick={onClose}>
              Upgrade{monthly ? ` for ${formatPrice(monthly)}/month${gst}` : ''}
            </Link>
          </Button>
        </>
      }
    >
      {shown && <p role="status" className="mb-4 rounded-md bg-muted px-3 py-2 text-sm text-foreground">{shown}</p>}
      <ul className="space-y-2 text-sm text-foreground">
        {planFeatures(pro, allowances?.pro).map((f) => (
          <li key={f} className="flex items-start gap-2">
            <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
            {f}
          </li>
        ))}
      </ul>
      {monthly && (
        <p className="mt-4 text-sm text-muted-foreground">
          {formatPrice(monthly)} a month{quarterly ? `, or ${formatPrice(quarterly)} every 3 months` : ''}{gst}.{allowances ? '' : ' One credit is one AI evaluation or draft.'} Cancel any time; everything outside AI stays free.
        </p>
      )}
    </Dialog>
  );
}
