import { useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { offeredPrices } from '../../lib/saas/plans';
import { RESULT_LIMITS, RESUME_LIMITS, creditBuys } from '../../lib/saas/limits';
import { useCreditWeights, usePlanCatalogue, usePlanCredits } from '../../lib/saas/hooks';
import type { PaidPlan, PlanId } from '../../lib/saas/types';
import { SegmentedControl } from '../ui/segmented';
import { cn } from '../../lib/utils';

type Cell = boolean | string;
type Row = { label: ReactNode; key: string; cells: Record<PlanId, Cell> };
type Group = { title: string; rows: Row[] };

const n = (v: number) => v.toLocaleString('en-IN');
const NAMES: Record<PlanId, string> = { free: 'Free', basic: 'Basic', pro: 'Pro' };
const all = (v: Cell): Record<PlanId, Cell> => ({ free: v, basic: v, pro: v });
const proOnly: Record<PlanId, Cell> = { free: false, basic: false, pro: true };

/** Real limits only (plans.ts, limits.ts, and the API's credits). Basic is Free plus AI credits. */
function planGroups(credits: Record<PlanId, number>, buys: string): Group[] {
  const ai = (v: number): Cell => (v > 0 ? n(v) : false);
  const withCredits = { free: credits.free > 0, basic: credits.basic > 0, pro: credits.pro > 0 };
  return [
    {
      title: 'Find jobs',
      rows: [
        { key: 'search', label: 'Search and filter every indexed posting', cells: all(true) },
        { key: 'results', label: `Results per search (${n(RESULT_LIMITS.anon)} without an account)`, cells: { free: n(RESULT_LIMITS.free), basic: n(RESULT_LIMITS.free), pro: n(RESULT_LIMITS.pro) } },
        { key: 'pipeline', label: 'Application pipeline and follow-up reminders', cells: all(true) },
      ],
    },
    {
      title: 'Apply',
      rows: [
        { key: 'autofill', label: 'Autofill in the browser extension (you click Submit)', cells: all(true) },
        { key: 'resumes', label: 'Resumes kept in your account', cells: { free: String(RESUME_LIMITS.free), basic: String(RESUME_LIMITS.basic), pro: String(RESUME_LIMITS.pro) } },
        { key: 'export', label: 'Export your data any time', cells: all(true) },
      ],
    },
    {
      title: 'AI',
      rows: [
        {
          key: 'credits',
          label: <>AI credits a month<span className="mt-0.5 block text-xs text-muted-foreground">A credit buys {buys}</span></>,
          cells: { free: ai(credits.free), basic: ai(credits.basic), pro: ai(credits.pro) },
        },
        { key: 'score', label: 'Match score: the skills you bring and the ones the job still wants', cells: withCredits },
        { key: 'drafts', label: 'Cover letters, answers, outreach drafts and tailored resumes', cells: withCredits },
        { key: 'import', label: 'Fill your profile from your resume', cells: withCredits },
        { key: 'matching', label: <>Background matching: new jobs scored for you every few hours <span className="text-xs text-muted-foreground">(Pro only)</span></>, cells: proOnly },
        { key: 'alerts', label: <>Match alerts on your phone or browser (push) <span className="text-xs text-muted-foreground">(Pro only)</span></>, cells: proOnly },
      ],
    },
  ];
}

function Mark({ v }: { v: Cell }) {
  if (typeof v === 'string') return <span className="text-base font-medium tabular-nums text-foreground">{v}</span>;
  return v ? (
    <>
      <Check aria-hidden="true" strokeWidth={2.25} className="mx-auto size-[18px] text-success" />
      <span className="sr-only">Included</span>
    </>
  ) : (
    <>
      <span aria-hidden="true" className="mx-auto block h-px w-3 bg-muted-foreground/50" />
      <span className="sr-only">Not included</span>
    </>
  );
}

// The Pro column carries a soft tint top to bottom, the only emphasis on the table.
const tint = (p: PlanId) => (p === 'pro' ? 'bg-primary-soft' : '');

type Head = Partial<Record<PlanId, ReactNode>> & { ctas?: Partial<Record<PlanId, ReactNode>> };

/**
 * Free, Basic and Pro as one table, rows grouped by job. Basic shows once the API sells it. `head` puts each plan's
 * price and button over its column (Pricing); without it the columns are headed by the plan name (the landing page).
 * Phones show Free and one paid plan at a time, with a switcher above, and the buttons under the table.
 */
export function PlanCompare({ head, corner, className }: { head?: Head; corner?: ReactNode; className?: string }) {
  const credits = usePlanCredits();
  const buys = creditBuys(useCreditWeights());
  const hasBasic = offeredPrices(usePlanCatalogue().data, 'INR', 'basic').length > 0;
  const plans: PlanId[] = hasBasic ? ['free', 'basic', 'pro'] : ['free', 'pro'];
  const [picked, setPicked] = useState<PaidPlan>('pro');
  // On phones only Free and the picked paid plan show.
  const shown = (p: PlanId) => (hasBasic && p !== 'free' && p !== picked ? 'hidden sm:table-cell' : '');
  const groups = planGroups(credits, buys);
  const col = head
    ? hasBasic ? 'w-[30%] sm:w-[22%]' : 'w-[26%] sm:w-[27%]'
    : hasBasic ? 'w-[24%] sm:w-28' : 'w-[22%] sm:w-28';
  const ctas = head?.ctas;

  return (
    <div className={className}>
      {hasBasic && (
        <SegmentedControl<PaidPlan>
          ariaLabel="Compare Free with"
          className="mb-4 sm:hidden"
          value={picked}
          onChange={setPicked}
          options={[{ value: 'basic', label: 'Free vs Basic' }, { value: 'pro', label: 'Free vs Pro' }]}
        />
      )}
      <table className="w-full table-fixed border-separate border-spacing-0 text-left text-base">
        <caption className="sr-only">What {plans.map((p) => NAMES[p]).join(', ')} include</caption>
        <thead>
          <tr>
            <td rowSpan={ctas ? 2 : 1} className="pr-3 pb-5 align-bottom">{corner}</td>
            {plans.map((p) => (
              <th
                key={p}
                scope="col"
                className={cn(col, tint(p), shown(p), p === 'pro' && 'rounded-t-md', 'px-2 align-top font-normal sm:px-4', head ? 'pt-4 pb-4' : 'pt-2 pb-2 text-center text-sm font-medium text-foreground')}
              >
                {head ? head[p] : NAMES[p]}
              </th>
            ))}
          </tr>
          {/* A row of its own, so the buttons line up whatever the prices above them say. Phones show them under the table. */}
          {ctas && (
            <tr className="hidden sm:table-row">
              {plans.map((p) => <td key={p} className={cn(tint(p), 'px-4 pb-5 align-top')}>{ctas[p]}</td>)}
            </tr>
          )}
        </thead>
        {groups.map((g, gi) => (
          <tbody key={g.title}>
            <tr>
              <th scope="rowgroup" className={cn('border-b border-border-strong pb-2 text-sm font-medium text-muted-foreground', gi === 0 ? 'pt-2' : 'pt-7')}>
                {g.title}
              </th>
              {plans.map((p) => <td key={p} className={cn(tint(p), shown(p), 'border-b border-border-strong')} />)}
            </tr>
            {g.rows.map((row, ri) => {
              const last = gi === groups.length - 1 && ri === g.rows.length - 1;
              return (
                <tr key={row.key}>
                  <th scope="row" className={cn('py-3 pr-3 font-normal leading-snug text-foreground', !last && 'border-b border-border')}>{row.label}</th>
                  {plans.map((p) => (
                    <td key={p} className={cn(tint(p), shown(p), 'px-2 py-3 text-center', last ? p === 'pro' && 'rounded-b-md' : 'border-b border-border')}>
                      <Mark v={row.cells[p]} />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
      {/* Phones: the column heads are too narrow for buttons. */}
      {ctas && (
        <div className="mt-6 flex flex-col gap-2 sm:hidden">
          {ctas[hasBasic ? picked : 'pro']}
          {ctas.free}
        </div>
      )}
    </div>
  );
}
