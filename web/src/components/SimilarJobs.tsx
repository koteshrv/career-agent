import useSWR from 'swr';
import { Link } from 'react-router-dom';
import { fetcher } from '../lib/api';

interface Similar { id: string; title: string; company: string; location: string | null; workplace_type: string | null }

/** GET /v1/jobs/:id/similar: open postings nearest in meaning (no AI call, public). Shows nothing while loading, on an error or when the API has none. */
export function SimilarJobs({ jobId }: { jobId: string }) {
  const { data } = useSWR<{ jobs: Similar[] }>(jobId ? `/v1/jobs/${jobId}/similar` : null, fetcher,
    { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false });
  const jobs = data?.jobs ?? [];
  if (!jobs.length) return null;
  return (
    <section aria-label="Similar jobs" className="mt-8 border-t border-border pt-5">
      <h3 className="mb-2 text-sm font-semibold text-foreground">Similar jobs</h3>
      <ul className="divide-y divide-border">
        {jobs.map((j) => (
          <li key={j.id}>
            <Link to={`/jobs/${j.id}`} className="block py-2 hover:bg-muted/60">
              <span className="block text-sm text-foreground">{j.title}</span>
              <span className="block text-xs text-muted-foreground">{[j.company, j.location, j.workplace_type].filter(Boolean).join(' · ')}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
