/**
 * The pay and notice filters as SQL over `structured_metadata` (no column holds them), the same facts the web card shows
 * (src/lib/jobFacts.ts salaryLpa): pay in LPA, only for rupees per year or per month (or a bare figure under 1,000 with no period, which is
 * already lakhs). A job that does not say (no pay, another currency, hourly, no notice) is never excluded: a missing fact passes.
 * `?` placeholders, for jobFilter's DB.prepare.
 */
const M = 'structured_metadata';
const num = (k: string) => `CASE WHEN jsonb_typeof(${M}->'${k}') = 'number' THEN (${M}->>'${k}')::numeric END`;
const lo0 = `COALESCE(NULLIF(${num('salary_min')}, 0), NULLIF(${num('salary_max')}, 0))`;
const period = `COALESCE(${M}->>'salary_period', '')`;
const inr = `UPPER(COALESCE(NULLIF(${M}->>'currency', ''), CASE WHEN country_code = 'IN' THEN 'INR' ELSE '' END)) IN ('INR', 'RS', '₹')`;
const k = `CASE ${period} WHEN 'month' THEN 12 WHEN 'hour' THEN 0 ELSE 1 END`;
const toLpa = (n: string) => `CASE WHEN ${period} = '' AND ${lo0} < 1000 THEN ${n} ELSE ROUND((${n}) * ${k} / 100000, 1) END`;
const known = `${lo0} IS NOT NULL AND (${inr}) AND (${k}) > 0`;
const lpaLo = `CASE WHEN ${known} THEN ${toLpa(lo0)} END`;
const lpaHi = `CASE WHEN ${known} AND ${num('salary_min')} > 0 AND ${num('salary_max')} > ${num('salary_min')} THEN ${toLpa(num('salary_max'))} END`;

/** Jobs paying at least `min` LPA at the top of their range and starting at no more than `max`; unknown pay passes. */
export function payCond(min?: number, max?: number, includeUnstated = true): { sql: string; params: number[] } {
  const unstated = includeUnstated ? `${lpaLo} IS NULL OR ${lpaLo} <= 0 OR ` : `${lpaLo} > 0 AND `;
  return { sql: `(${unstated}(COALESCE(${lpaHi}, ${lpaLo}) >= ? AND ${lpaLo} <= ?))`, params: [min ?? 0, max ?? 1e9] };
}
/** Jobs whose notice period is at most `days`; unknown passes. */
export function noticeCond(days: number, includeUnstated = true): { sql: string; params: number[] } {
  return { sql: `CASE WHEN jsonb_typeof(${M}->'notice_period_days') = 'number' THEN (${M}->>'notice_period_days')::numeric <= ? ELSE ${includeUnstated} END`, params: [days] };
}
