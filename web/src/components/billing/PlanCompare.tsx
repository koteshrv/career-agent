import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { planById } from '../../lib/saas/plans';
import { RESULT_LIMITS, RESUME_LIMITS } from '../../lib/saas/limits';
import { useAllowances } from '../../lib/saas/hooks';
import type { Allowances } from '../../lib/saas/types';
import { cn } from '../../lib/utils';

type Cell = boolean | string;
type Group = { title: string; rows: [label: string, free: Cell, pro: Cell][] };

const n = (v: number) => v.toLocaleString('en-IN');

const count = (v: number): Cell => (v > 0 ? n(v) : false);

/** The AI rows: one per monthly allowance, or an older API's single credits row (on for Free only when it has some). */
function aiRows(freeCredits: number, allowances?: { free: Allowances; pro: Allowances }): Group['rows'] {
  if (allowances) {
    const { free, pro } = allowances;
    return [
      ['Job match evaluations a month (one per job scored)', count(free.evaluate), count(pro.evaluate)],
      ['Drafts a month: cover letters, cold emails and tailored resumes', count(free.draft), count(pro.draft)],
      ['AI answers a month: application questions, in the app or the extension', count(free.answer), count(pro.answer)],
      ['Resume imports a month (fill your profile from your resume)', count(free.resume_import), count(pro.resume_import)],
      ['Match alerts on your phone or browser (push)', false, true],
    ];
  }
  const ai = freeCredits > 0;
  return [
    ['AI credits a month (one per score or draft)', ai ? n(freeCredits) : false, n(planById('pro').credits)],
    ['Match score: the skills you bring and the ones the job still wants', ai, true],
    ['Cover letters, answers and outreach drafts', ai, true],
    ['Fill your profile from your resume', ai, true],
    ['Match alerts on your phone or browser (push)', false, true],
  ];
}

/** Real limits only (plans.ts, limits.ts, and the API's allowances). */
function planGroups(freeCredits: number, allowances?: { free: Allowances; pro: Allowances }): Group[] {
  return [
    {
      title: 'Find jobs',
      rows: [
        ['Search and filter every indexed posting', true, true],
        [`Results per search (${n(RESULT_LIMITS.anon)} without an account)`, n(RESULT_LIMITS.free), n(RESULT_LIMITS.pro)],
        ['Application pipeline and follow-up reminders', true, true],
      ],
    },
    {
      title: 'Apply',
      rows: [
        ['Autofill in the browser extension (you click Submit)', true, true],
        ['Resumes kept in your account', String(RESUME_LIMITS.free), String(RESUME_LIMITS.pro)],
        ['Export your data any time', true, true],
      ],
    },
    {
      title: 'AI',
      rows: aiRows(freeCredits, allowances),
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
const pro = 'bg-primary-soft';

/**
 * Free vs Pro as one table, rows grouped by job. `head` puts each plan's price and button over its column
 * (Pricing); without it the columns are headed by the plan name (the landing page).
 */
export function PlanCompare({ freeCredits, head, corner, className }: { freeCredits: number; head?: { free: ReactNode; pro: ReactNode; ctas?: { free: ReactNode; pro: ReactNode } }; corner?: ReactNode; className?: string }) {
  const groups = planGroups(freeCredits, useAllowances());
  const col = head ? 'w-[26%] sm:w-[27%]' : 'w-[22%] sm:w-28';
  return (
    <table className={cn('w-full table-fixed border-separate border-spacing-0 text-left text-base', className)}>
      <caption className="sr-only">What Free and Pro include</caption>
      <thead>
        <tr>
          <td rowSpan={head?.ctas ? 2 : 1} className="pr-3 pb-5 align-bottom">{corner}</td>
          <th scope="col" className={cn(col, 'px-2 align-top font-normal sm:px-4', head ? 'pt-4 pb-4' : 'pt-2 pb-2 text-center text-sm font-medium text-foreground')}>
            {head ? head.free : 'Free'}
          </th>
          <th scope="col" className={cn(col, pro, 'rounded-t-md px-2 align-top font-normal sm:px-4', head ? 'pt-4 pb-4' : 'pt-2 pb-2 text-center text-sm font-medium text-foreground')}>
            {head ? head.pro : 'Pro'}
          </th>
        </tr>
        {/* A row of its own, so the buttons line up whatever the prices above them say. Phones show them under the table. */}
        {head?.ctas && (
          <tr className="hidden sm:table-row">
            <td className="px-4 pb-5 align-top">{head.ctas.free}</td>
            <td className={cn(pro, 'px-4 pb-5 align-top')}>{head.ctas.pro}</td>
          </tr>
        )}
      </thead>
      {groups.map((g, gi) => (
        <tbody key={g.title}>
          <tr>
            <th scope="rowgroup" className={cn('border-b border-border-strong pb-2 text-sm font-medium text-muted-foreground', gi === 0 ? 'pt-2' : 'pt-7')}>
              {g.title}
            </th>
            <td className="border-b border-border-strong" />
            <td className={cn(pro, 'border-b border-border-strong')} />
          </tr>
          {g.rows.map(([label, free, paid], ri) => {
            const last = gi === groups.length - 1 && ri === g.rows.length - 1;
            return (
              <tr key={label}>
                <th scope="row" className={cn('py-3 pr-3 font-normal leading-snug text-foreground', !last && 'border-b border-border')}>{label}</th>
                <td className={cn('px-2 py-3 text-center', !last && 'border-b border-border')}><Mark v={free} /></td>
                <td className={cn(pro, 'px-2 py-3 text-center', last ? 'rounded-b-md' : 'border-b border-border')}><Mark v={paid} /></td>
              </tr>
            );
          })}
        </tbody>
      ))}
    </table>
  );
}
