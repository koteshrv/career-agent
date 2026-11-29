import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { Page } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { useNoIndex } from '../lib/docMeta';
import { SELFHOST } from '../lib/mode';

const ALL_LINKS: [string, string, string][] = [
  ['/jobs', 'Browse jobs', 'Fresh roles from company career sites'],
  ['/companies', 'Companies', 'Who is hiring, and for what'],
  ['/skills', 'Skills', 'Jobs by skill and city'],
  ['/insights', 'Insights', 'Hiring trends by field'],
  ['/pricing', 'Pricing', 'What is free and what the pass adds'],
  ['/status', 'Status', 'Is the service up'],
];
const LINKS = SELFHOST ? ALL_LINKS.filter(([to]) => to !== '/pricing' && to !== '/status') : ALL_LINKS;

/** Unknown URL. SEOUpdater already marks it noindex; public/404.html gives crawlers the real 404 status where Pages allows. */
export function NotFound() {
  const { pathname } = useLocation();
  useNoIndex(true); // a public-looking path (/skills/x) that holds nothing must not be indexed
  const nav = useNavigate();
  // A dead link usually still names what it was about: /job/senior-react-dev → "senior react dev".
  const guess = decodeURIComponent(pathname.split('/').filter(Boolean).pop() ?? '').replace(/[-_+]+/g, ' ').replace(/\d{4,}/g, '').trim();
  const [q, setQ] = useState(guess.length > 2 ? guess : '');
  return (
    <Page width="narrow">
      <div className="py-12">
        <p className="text-sm text-muted-foreground">404</p>
        <h1 className="mt-1 text-2xl font-semibold">We can't find that page</h1>
        <p className="mt-2 text-muted-foreground">
          <span className="break-all font-mono text-sm">{pathname}</span> doesn't lead anywhere. The link may be old, or the job may have closed. Try a search instead.
        </p>
        <form
          className="mt-6 flex gap-2"
          onSubmit={(e) => { e.preventDefault(); nav(q.trim() ? `/jobs?q=${encodeURIComponent(q.trim())}` : '/jobs'); }}
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Role, skill or company"
              aria-label="Search jobs"
              className="h-10 w-full rounded-md border border-border bg-background pl-9 pr-3 text-sm"
            />
          </div>
          <Button type="submit" variant="primary">Search jobs</Button>
        </form>
        <ul className="mt-8 grid gap-3 sm:grid-cols-2">
          {LINKS.map(([to, label, hint]) => (
            <li key={to}>
              <Link to={to} className="block rounded-lg border border-border p-3 hover:bg-muted">
                <span className="font-medium">{label}</span>
                <span className="block text-sm text-muted-foreground">{hint}</span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-sm text-muted-foreground">Still stuck? <Link to="/contact" className="underline">Tell us what you were looking for</Link>.</p>
      </div>
    </Page>
  );
}
