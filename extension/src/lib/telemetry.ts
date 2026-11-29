/**
 * Anonymous stats: on by default, switched off in Settings → "Share anonymous data". They go to the hosted CareerAgent
 * API in every mode (cloud, local, BYOK), never to the user's own server or provider: routeFor('stats') in
 * src/lib/mode.ts is the rule, HOSTED_API is its answer. The other API calls are AI and account calls (src/lib/backend.ts).
 * What each one sends is listed in the README under "Data sent". Background worker only.
 */
import { getSettings } from './storage';
import type { CompanySignal, JobDetails } from '../types';
import { HOSTED_API as API } from './api';
const signalCache = new Map<string, { at: number; value: CompanySignal | null }>();

export const statsEnabled = async () => (await getSettings()).shareAnonymousStats === true;

/** Funnel event: the posting's URL and whether it was saved or applied to. Nothing about the user. */
export async function sendFunnel(job: Pick<JobDetails, 'url'> | undefined, status: 'SAVED' | 'APPLIED'): Promise<boolean> {
  if (!job?.url || !(await statsEnabled())) return false;
  try {
    await fetch(`${API}/v1/telemetry/funnel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ job_id: job.url, status }),
    });
    return true;
  } catch (e) {
    console.warn('[CareerAgent] Funnel stats failed:', e);
    return false;
  }
}

export const companySlug = (company: string) => company.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Community signal for a company (response times, ghosting). Sends only the company slug. Cached an hour. */
export async function companySignal(company: string): Promise<CompanySignal | null> {
  const slug = companySlug(company);
  if (!slug || !(await statsEnabled())) return null;
  const hit = signalCache.get(slug);
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.value;
  let value: CompanySignal | null = null;
  try {
    const res = await fetch(`${API}/v1/intelligence/company/${encodeURIComponent(slug)}`);
    if (res.ok) {
      const i = (await res.json())?.intelligence;
      if (i && typeof i.total_applications === 'number' && i.total_applications >= 3) {
        value = {
          company_slug: i.company_slug,
          total_applications: i.total_applications,
          interview_rate: Number(i.interview_rate) || 0,
          ghost_score: Number(i.ghost_score) || 0,
          median_response_days: i.median_response_days === null ? null : Number(i.median_response_days),
        };
      }
    }
  } catch {
    value = null;
  }
  signalCache.set(slug, { at: Date.now(), value });
  return value;
}
