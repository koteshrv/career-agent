import { useAiUsage } from '../../lib/saas/hooks';
import { cn } from '../../lib/utils';

const LABEL: Record<string, string> = {
  score: 'Evaluations', evaluate: 'Evaluations', ai_evaluate: 'Evaluations',
  tailor: 'Tailored resumes', autofill_map: 'Autofill field mapping',
  draft: 'Drafts', ai_drafts: 'Drafts', drafts: 'Drafts',
  resume_import: 'Resume imports', ai_resume_import: 'Resume imports',
};
const label = (k: string) => LABEL[k] ?? k.replace(/^ai_/, '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
/** "What costs credits": the response's weights when present, else the beta defaults. */
const COSTS: Array<[string, string[], number]> = [
  ['Bulk evaluation (up to 20 jobs)', ['bulk_evaluate', 'evaluate_bulk', 'bulk'], 2],
  ['Single evaluation', ['evaluate', 'score'], 0.5],
  ['Cover letter', ['draft', 'cover_letter'], 0.5],
  ['Resume import', ['resume_import'], 0.5],
  ['Tailored resume', ['tailor'], 1],
  ['Answers', ['answer', 'autofill_map'], 0.25],
];
const costOf = (w: Record<string, number> | undefined, keys: string[], dflt: number) => keys.map((k) => w?.[k]).find((n) => typeof n === 'number') ?? dflt;
const compact = (n: number) => new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);

function Bar({ used, max, name }: { used: number; max: number; name: string }) {
  const pct = max > 0 ? Math.min(100, (used / max) * 100) : 0;
  return (
    <div
      role="meter"
      aria-label={name}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(used, max)}
      className="h-2 w-full overflow-hidden rounded-full bg-muted"
    >
      <div className={cn('h-full rounded-full', pct >= 100 ? 'bg-destructive' : pct >= 80 ? 'bg-warning' : 'bg-primary')} style={{ width: `${pct}%` }} />
    </div>
  );
}

/**
 * Today's AI calls per feature against the daily caps, and this month's token budget (GET /v1/ai/usage). Nothing on an
 * API without the route. An API with monthly credits (shown by <CreditMeter>) keeps the tokens as a safety cap
 * only, so they are not shown next to the credits.
 */
export function AiUsageMeter({ className }: { className?: string }) {
  const { data } = useAiUsage();
  if (!data) return null;
  // The API sends per-feature caps as limits.daily (score, draft, tailor, resume_import, autofill_map).
  // The API sends units inside daily_limits ({ score: { limit, used, unit } }); older builds sent a flat `units` map.
  const units = data.units ?? (data.daily_limits ? Object.fromEntries(Object.entries(data.daily_limits).map(([k, v]) => [k, v.unit ?? 'calls'])) : undefined);
  const caps = data.limits?.daily ?? data.limits?.today ?? {};
  // A feature the plan does not include (cap 0) and that was not used shows nothing, so Free shows no meter at all.
  const features = [...new Set([...Object.keys(caps), ...Object.keys(data.today ?? {})])].filter((k) => (caps[k] ?? 0) > 0 || (data.today?.[k] ?? 0) > 0);
  const monthly = !!(data.usage?.credits || data.usage?.features);
  const budget = monthly ? 0 : data.limits?.month_tokens ?? 0;
  const tokens = data.month_tokens ?? 0;
  if (budget <= 0 && features.length === 0 && !units && !data.weights) return null;
  return (
    <div className={cn('flex flex-col gap-4', className)}>
      {budget > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="font-medium text-foreground">AI this month</span>
            <span className="tabular-nums text-muted-foreground">{compact(tokens)} of {compact(budget)} tokens</span>
          </div>
          <Bar used={tokens} max={budget} name="AI tokens used this month" />
        </div>
      )}
      {features.length > 0 && (
        <div>
          <p className="text-sm font-medium text-foreground">{monthly ? 'Daily limits' : 'Today'}</p>
          <dl className="mt-1.5 grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-3">
            {features.map((k) => {
              const used = data.today?.[k] ?? 0;
              const max = caps[k] ?? 0;
              return (
                <div key={k} className="flex flex-col gap-1">
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <dt className="text-muted-foreground">{label(k)}{units?.[k] === 'jobs' ? ' (jobs)' : ''}</dt>
                    <dd className="tabular-nums text-foreground">{max > 0 ? `${used} of ${max}${units ? ' a day' : ''}` : used}</dd>
                  </div>
                  {max > 0 && <Bar used={used} max={max} name={`${label(k)} today`} />}
                </div>
              );
            })}
          </dl>
        </div>
      )}
      {(units || data.weights || data.usage?.weights) && (
        <div>
          <p className="text-sm font-medium text-foreground">What costs credits</p>
          <ul className="mt-1.5 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {COSTS.map(([name, keys, dflt]) => (
              <li key={name} className="flex justify-between gap-2">
                <span className="text-muted-foreground">{name}</span>
                <span className="tabular-nums text-foreground">{costOf(data.weights ?? data.usage?.weights, keys, dflt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
