import { Link, useLocation } from 'react-router-dom';
import { Check } from 'lucide-react';
import { Dialog } from '../ui/dialog';
import { Button } from '../ui/button';
import { billableCurrency, formatPrice, planById, priceFor } from '../../lib/saas/plans';
import { getInitialCurrency } from '../../lib/geoPricing';

/** What Pro unlocks and what it costs, with a straight path to checkout. Prices are display-only; the server charges from its own table. */
export function UpgradeDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const location = useLocation();
  const pro = planById('pro');
  const currency = billableCurrency(getInitialCurrency().currency);
  const monthly = priceFor(pro, currency, 'month');
  const yearly = priceFor(pro, currency, 'year');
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
              Upgrade{monthly ? ` for ${formatPrice(monthly)}/month` : ''}
            </Link>
          </Button>
        </>
      }
    >
      <ul className="space-y-2 text-sm text-foreground">
        {pro.features.map((f) => (
          <li key={f} className="flex items-start gap-2">
            <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
            {f}
          </li>
        ))}
      </ul>
      {monthly && (
        <p className="mt-4 text-sm text-muted-foreground">
          {formatPrice(monthly)} a month{yearly ? `, or ${formatPrice(yearly)} a year` : ''}. One credit is one AI evaluation or draft. Cancel any time; everything outside AI stays free.
        </p>
      )}
    </Dialog>
  );
}
