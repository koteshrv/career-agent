import { Link } from 'react-router-dom';
import { Check, Search } from 'lucide-react';
import { CompanyLogo } from '../CompanyLogo';
import { Mark } from '../Logo';
import { cn } from '../../lib/utils';

/**
 * "What you can do" as six tiles, each with a small picture of the real feature (sample data, drawn in the page's own
 * tokens) above its title and one line. The pictures are static: the page has one moving thing, the logo row.
 */

const Pic = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <div aria-hidden="true" className={cn('relative flex h-[188px] flex-col justify-center gap-2 overflow-hidden rounded-lg border border-border bg-muted/60 p-4', className)}>
    {children}
  </div>
);

const have = 'inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-xs text-success';
const want = 'inline-flex items-center gap-1 rounded-full border border-dashed border-border-strong px-2 py-0.5 text-xs text-muted-foreground';

/** A score as a ring: the share of the circle that is filled is the score. */
function Ring({ value, size = 44 }: { value: number; size?: number }) {
  return (
    <span
      className="grid shrink-0 place-items-center rounded-full text-sm font-semibold tabular-nums text-foreground"
      style={{ width: size, height: size, background: `conic-gradient(var(--color-success) ${value * 3.6}deg, var(--color-border) 0)` }}
    >
      <span className="grid place-items-center rounded-full bg-card" style={{ width: size - 8, height: size - 8 }}>{value}</span>
    </span>
  );
}

function SearchPic() {
  const rows = [['Razorpay', 'Backend Engineer', 'Bengaluru'], ['Swiggy', 'Senior SDE', 'Bengaluru · Remote'], ['Flipkart', 'Platform Engineer', 'Bengaluru']] as const;
  return (
    <Pic>
      <div className="flex items-center gap-2 rounded-md border border-border-strong bg-card px-3 py-2 text-sm text-foreground shadow-sm">
        <Search className="size-4 text-muted-foreground" />
        backend engineer bengaluru
        <span className="ml-auto h-4 w-px animate-pulse bg-foreground" />
      </div>
      {rows.map(([c, t, l]) => (
        <div key={c} className="flex items-center gap-2.5 rounded-md bg-card px-2.5 py-1.5">
          <CompanyLogo name={c} size={24} className="size-6 rounded-sm border border-border" />
          <span className="truncate text-sm text-foreground">{t}</span>
          <span className="ml-auto shrink-0 truncate text-xs text-muted-foreground">{l}</span>
        </div>
      ))}
    </Pic>
  );
}

function RankedPic() {
  const rows = [[92, 'Staff Engineer', 'Atlassian'], [86, 'Backend Engineer', 'Stripe'], [71, 'Platform Engineer', 'Uber']] as const;
  return (
    <Pic>
      {rows.map(([v, t, c]) => (
        <div key={t} className="flex items-center gap-3 rounded-md bg-card px-2.5 py-1.5">
          <Ring value={v} size={36} />
          <div className="min-w-0">
            <p className="truncate text-sm text-foreground">{t}</p>
            <p className="truncate text-xs text-muted-foreground">{c}</p>
          </div>
          <span className={cn(have, 'ml-auto hidden shrink-0 sm:inline-flex')}>{v > 80 ? 'Strong fit' : 'Good fit'}</span>
        </div>
      ))}
    </Pic>
  );
}

/** Two steps: an instant estimate on every job (no AI call), then the full read you ask for on the ones that matter. */
function EvaluatePic() {
  return (
    <Pic className="justify-between gap-2.5 py-3.5">
      <div className="rounded-md bg-card px-3 py-2">
        <p className="flex items-center justify-between text-xs text-muted-foreground"><span>Match estimate · every job</span><span className="text-success">Free</span></p>
        <div className="mt-1.5 flex items-center gap-2.5">
          <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-border"><span className="block h-full w-[84%] rounded-full bg-success" /></span>
          <span className="text-sm font-semibold tabular-nums text-foreground">84%</span>
        </div>
      </div>
      <span className="mx-auto -my-1 text-xs text-muted-foreground">then, on the ones you care about</span>
      <div className="rounded-md bg-card px-3 py-2">
        <p className="flex items-center justify-between text-xs text-muted-foreground"><span>AI evaluation · full read</span><span>1 credit</span></p>
        <div className="mt-1.5 flex items-center gap-2.5">
          <Ring value={88} size={34} />
          <div className="flex min-w-0 flex-wrap gap-1">
            <span className={have}><Check className="size-3" />React</span><span className={have}><Check className="size-3" />Node.js</span><span className={want}>Kafka</span>
          </div>
        </div>
      </div>
    </Pic>
  );
}

function TailorPic() {
  return (
    <Pic>
      <p className="text-xs text-muted-foreground">Your bullet</p>
      <p className="rounded-md bg-card px-2.5 py-2 text-sm text-muted-foreground line-through decoration-muted-foreground/50">Built APIs for the checkout service</p>
      <p className="text-xs text-muted-foreground">Tailored for this job</p>
      <p className="rounded-md bg-card px-2.5 py-2 text-sm text-foreground">Built <mark className="rounded-xs bg-tint-yellow px-0.5 text-foreground">Node.js</mark> APIs for the checkout service</p>
    </Pic>
  );
}

function AutofillPic() {
  const fields = [['Full name', 'Asha Rao'], ['Notice period', '30 days'], ['Expected CTC', '28 LPA']] as const;
  return (
    <Pic>
      {fields.map(([k, v]) => (
        <div key={k} className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-sm">
          <span className="text-xs text-muted-foreground">{k}</span>
          <span className="flex items-center gap-1.5 text-foreground">{v}<Check className="size-3.5 text-success" /></span>
        </div>
      ))}
      <div className="mt-1 flex items-center justify-between rounded-md bg-card px-2.5 py-1.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><Mark size={16} />Filled. Stops before Submit.</span>
        <span className="rounded-sm border border-border-strong px-2 py-0.5 text-foreground">Submit</span>
      </div>
    </Pic>
  );
}

function TrackPic() {
  const cols = [['Saved', 12, ['Stripe', 'Uber']], ['Applied', 5, ['Razorpay', 'Swiggy']], ['Interview', 2, ['Atlassian']], ['Offer', 1, ['Flipkart']]] as const;
  return (
    <Pic className="h-auto sm:h-[188px]">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {cols.map(([t, n, names]) => (
          <div key={t} className="rounded-md bg-card p-2">
            <p className="flex items-center justify-between text-xs text-muted-foreground">{t}<span className="tabular-nums text-foreground">{n}</span></p>
            <div className="mt-2 space-y-1.5">
              {names.map((c) => (
                <div key={c} className="flex items-center gap-1.5 rounded-sm border border-border px-1.5 py-1">
                  <CompanyLogo name={c} size={16} className="size-4 rounded-xs" /><span className="truncate text-xs text-foreground">{c}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Pic>
  );
}

function Tile({ title, body, to, className, children }: { title: string; body: string; to?: string; className?: string; children: React.ReactNode }) {
  return (
    <li className={cn('group flex flex-col gap-4 rounded-xl border border-border bg-card p-4 transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-md', className)}>
      {children}
      <div className="px-1 pb-1">
        <h3 className="text-lg font-medium text-foreground">{to ? <Link to={to} className="underline-offset-4 hover:underline">{title}</Link> : title}</h3>
        <p className="mt-1 text-base leading-relaxed text-muted-foreground">{body}</p>
      </div>
    </li>
  );
}

export function Bento({ jobs }: { jobs: string }) {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
      <Tile className="lg:col-span-3" title="Search jobs straight from employers" body={`${jobs} postings from company career sites, worldwide. Filter by country, city, workplace and date. Every posting links to its source.`}><SearchPic /></Tile>
      <Tile className="lg:col-span-3" title="A ranked list made for you" body="Add your resume once. Jobs are ranked against your skills, target roles and experience, best fit first."><RankedPic /></Tile>
      <Tile className="lg:col-span-2" title="Instant match, then a full AI read" body="Every job gets an instant estimate from the meaning of your resume, not just keywords. Ask for an AI evaluation and it reads the whole posting: a score, why, and the gaps."><EvaluatePic /></Tile>
      <Tile className="lg:col-span-2" title="Tailored resume and cover letter" body="Your own resume, reordered and reworded for the posting. Every change is checked against what your resume says."><TailorPic /></Tile>
      <Tile className="sm:col-span-2 lg:col-span-2" to="/extension" title="Autofill with the extension" body="Fills application forms from your profile and stops before Submit. Nothing is sent without you."><AutofillPic /></Tile>
      <Tile className="sm:col-span-2 lg:col-span-6" title="Track every application" body="A simple pipeline from saved to offer, with notes and follow-ups."><TrackPic /></Tile>
    </ul>
  );
}
