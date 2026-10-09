// Cars24: careers.cars24.com/<slug>/?id=<hex> is a JS shell; the BFF API returns the full JD.
import { fetchJsonWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['careers.cars24.com'];
const idOf = url => { try { return new URL(url).searchParams.get('id'); } catch { return null; } };

export function cars24ToText(d) {
  const meta = [
    d.designation || d.job_title,
    d.department && `Department: ${d.department}`,
    d.employee_type && `Employment type: ${d.employee_type}`,
    d.experience_from && `Experience: ${d.experience_from}${d.experience_to ? `-${d.experience_to}` : '+'} ${d.unit_experience || 'years'}`,
    Array.isArray(d.location_city) && d.location_city.length && `Locations: ${d.location_city.join(', ')}`,
  ].filter(Boolean).join('\n');
  const jd = htmlToTextFull(d.job_description);
  return jd && joinParts([meta, jd]); // metadata alone is not a JD
}

export default {
  id: 'cars24',
  hosts,
  matches: job => hosts.some(h => (job.url || '').includes(h)) && !!idOf(job.url),
  async fetch(job, ctx) {
    const r = await fetchJsonWithRetry(ctx, `https://api.cars24.com/gw/plt/bffsvc/api/jobs/${encodeURIComponent(idOf(job.url))}`, { timeoutMs: 15000 });
    // status 0 / "Job was not Found" is how the API reports a removed posting.
    if (!r || r.status === 0 || !r.data || typeof r.data !== 'object') return { text: '', closed: true };
    const text = cars24ToText(r.data);
    return text ? { text } : null;
  },
};
