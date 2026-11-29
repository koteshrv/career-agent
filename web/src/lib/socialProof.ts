/** GET /v1/jobs/:id/stats body: counts are null under the API's minimum (5), and then not shown. */
export interface JobStats { views?: number | null; applies?: number | null; window_days?: number }

const num = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** The lines to show for a job: only counts the API disclosed, in plain words. Empty for anything else (error, 404, null counts). */
export function socialProofLines(s: JobStats | null | undefined): string[] {
  if (!s || typeof s !== 'object') return [];
  const days = num(s.window_days) ? s.window_days : 30;
  const fmt = (n: number) => n.toLocaleString('en-IN');
  const out: string[] = [];
  if (num(s.views)) out.push(`${fmt(s.views)} ${s.views === 1 ? 'view' : 'views'} in the last ${days} days`);
  if (num(s.applies)) out.push(`${fmt(s.applies)} ${s.applies === 1 ? 'apply click' : 'apply clicks'}`);
  return out;
}
