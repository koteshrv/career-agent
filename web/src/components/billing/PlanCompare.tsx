import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { CREDIT_WEIGHTS, DOCUMENT_DAYS, DOCUMENT_LIMITS, RESULT_LIMITS, RESUME_LIMITS, credits as creditCount } from '../../lib/saas/limits';
import { useCreditWeights, usePlanCredits } from '../../lib/saas/hooks';
import type { PlanId } from '../../lib/saas/types';
import { cn } from '../../lib/utils';

type Cell = boolean | string;
type Row = { label: ReactNode; note?: ReactNode; key: string; cells: Record<PlanId, Cell> };
type Group = { title: string; rows: Row[] };

const n = (v: number) => v.toLocaleString('en-IN');
const NAMES: Record<PlanId, string> = { free: 'Free', basic: 'Pro', pro: 'Pro' };
const per = (p: Record<PlanId, number>): Record<PlanId, Cell> => ({ free: n(p.free), basic: n(p.basic), pro: n(p.pro) });
const each = (w: number) => `${creditCount(w)} credit${w === 1 ? '' : 's'} each`;

/** The basics every plan has, Free included: listed once under the table instead of a column of ticks. */
const EVERY_PLAN = [
  'Search and filter every indexed posting',
  'Application pipeline and follow-up reminders, on every device you sign in on',
  'Autofill in the browser extension (you click Submit)',
  'The MCP server: search jobs from Claude, ChatGPT and other AI tools',
];

/**
 * Only what differs, from the real limits (limits.ts and the API's credits and weights). The AI rows say how many
 * of each the month's credits buy, so Free's 10 credits read as 10, not as a tick.
 */
function planGroups(credits: Record<PlanId, number>, weights: typeof CREDIT_WEIGHTS): Group[] {
  const upTo = (w: number): Record<PlanId, Cell> => {
    const one = (c: number): Cell => (c >= w ? `Up to ${n(Math.floor(c / w + 1e-9))}` : false);
    return { free: one(credits.free), basic: one(credits.basic), pro: one(credits.pro) };
  };
  return [
    {
      title: 'AI each month',
      rows: [
        { key: 'credits', label: 'AI credits', note: 'One pool for every AI action, reset monthly', cells: per(credits) },
        { key: 'score', label: 'Match scores', note: `${each(weights.evaluate)}: your fit, and the skills the job still wants`, cells: upTo(weights.evaluate) },
        { key: 'drafts', label: 'Cover letters, answers and outreach drafts', note: each(weights.draft), cells: upTo(weights.draft) },
        { key: 'tailor', label: 'Tailored resumes', note: each(weights.tailor), cells: upTo(weights.tailor) },
      ],
    },
    {
      title: 'Limits',
      rows: [
        { key: 'results', label: 'Results per search', note: `${n(RESULT_LIMITS.anon)} without an account`, cells: { free: n(RESULT_LIMITS.free), basic: n(RESULT_LIMITS.free), pro: n(RESULT_LIMITS.free) } },
        { key: 'resumes', label: 'Resumes kept in your account', cells: per(RESUME_LIMITS) },
        { key: 'docs', label: 'Saved documents', note: `Tailored resumes and cover letters, kept ${DOCUMENT_DAYS} days`, cells: per(DOCUMENT_LIMITS) },
      ],
    },
  ];
}

function Mark({ v }: { v: Cell }) {
  if (typeof v === 'string') return <span className="font-medium tabular-nums text-foreground">{v}</span>;
  return v ? (
    <>
      <Check aria-hidden="true" strokeWidth={2.25} className="mx-auto size-[18px] text-success" />
      <span className="sr-only">Included</span>
    </>
  ) : (
    <>
      <span aria-hidden="true" className="text-muted-foreground">–</span>
      <span className="sr-only">Not included</span>
    </>
  );
}

// The Pro column (stored as 'basic') carries a soft brand tint top to bottom, the only emphasis on the table.
const PRO: PlanId = 'basic';
const tint = (p: PlanId) => (p === PRO ? 'bg-primary-soft' : '');

/** Where Free and Pro differ, as one table grouped by kind, then the basics every plan shares in one list. */
export function PlanCompare({ className }: { className?: string }) {
  const credits = usePlanCredits();
  const weights = { ...CREDIT_WEIGHTS, ...useCreditWeights() };
  const plans: PlanId[] = ['free', PRO];
  const shown = (_p: PlanId) => '';
  const groups = planGroups(credits, weights);

  return (
    <div className={className}>
      <table className="w-full table-fixed border-separate border-spacing-0 text-left text-sm sm:text-base">
        <caption className="sr-only">How {plans.map((p) => NAMES[p]).join(', ')} differ</caption>
        <thead>
          <tr>
            <td />
            {plans.map((p) => (
              <th key={p} scope="col" className={cn('w-[27%] sm:w-36', tint(p), shown(p), p === PRO && 'rounded-t-md', 'px-2 pt-3 pb-2 text-center text-sm font-medium text-foreground')}>
                {NAMES[p]}
              </th>
            ))}
          </tr>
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
                  <th scope="row" className={cn('py-3 pr-3 font-normal leading-snug text-foreground', !last && 'border-b border-border')}>
                    {row.label}
                    {row.note && <span className="mt-0.5 block text-xs text-muted-foreground">{row.note}</span>}
                  </th>
                  {plans.map((p) => (
                    <td key={p} className={cn(tint(p), shown(p), 'px-2 py-3 text-center', last ? p === PRO && 'rounded-b-md' : 'border-b border-border')}>
                      <Mark v={row.cells[p]} />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
      <div className="mt-6 rounded-md border border-border bg-card p-4 sm:p-5">
        <h3 className="text-sm font-medium text-foreground">Included in every plan, Free too</h3>
        <ul className="mt-3 grid gap-x-6 gap-y-2 text-sm text-muted-foreground sm:grid-cols-2">
          {EVERY_PLAN.map((f) => (
            <li key={f} className="flex gap-2">
              <Check aria-hidden="true" strokeWidth={2.25} className="mt-0.5 size-4 shrink-0 text-success" />
              {f}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
