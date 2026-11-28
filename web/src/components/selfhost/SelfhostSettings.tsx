import { useEffect, useState } from 'react';
import { mutate } from 'swr';
import { Check, Copy, Eye, EyeOff, RefreshCw } from 'lucide-react';
import { Section } from '../ui/page';
import { Button } from '../ui/button';
import { Select } from '../ui/field';
import { useToast } from '../ui/toast';
import { selfhost, SCHEDULE_HOURS, type ScheduleHours } from '../../lib/selfhost';
import { AiForm } from './AiForm';
import { BoardPicker } from './BoardPicker';
import { CrawlControl, RunsTable } from './Crawl';
import { EnrichmentSettings } from './Enrichment';
import { useSelfhostStatus } from './useSelfhost';

export const EXTENSION_URL = 'http://localhost:8080';
const SCHEDULE_HINT = 'careeragent-selfhost-schedule';
const scheduleLabel = (h: number) => (h === 0 ? 'Manual only' : `Every ${h} hours`);

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button size="sm" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => {}); }} aria-label={label}>
      {done ? <Check aria-hidden /> : <Copy aria-hidden />}{done ? 'Copied' : 'Copy'}
    </Button>
  );
}

function Schedule() {
  const toast = useToast();
  const { data: status } = useSelfhostStatus(false);
  // What the person just picked, until the server's own value (or the remembered one) takes over again.
  const [picked, setHours] = useState<number | null>(null);
  let saved: number | null = null;
  try { const v = localStorage.getItem(SCHEDULE_HINT); saved = v === null ? null : Number(v); } catch { /* storage blocked */ }
  const hours = picked ?? status?.crawler.every_hours ?? saved ?? 12;
  const change = async (h: ScheduleHours) => {
    const before = picked;
    setHours(h);
    try {
      await selfhost().putSchedule(h);
      try { localStorage.setItem(SCHEDULE_HINT, String(h)); } catch { /* storage blocked */ }
      await mutate('selfhost:status');
      toast(`Crawl schedule: ${scheduleLabel(h).toLowerCase()}.`, 'success');
    } catch (e) {
      setHours(before);
      toast(e instanceof Error ? e.message : 'Could not save the schedule.', 'error');
    }
  };
  const next = status?.crawler.next_run_at;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Select aria-label="Crawl schedule" value={hours} onChange={(e) => void change(Number(e.target.value) as ScheduleHours)} className="w-48">
        {SCHEDULE_HOURS.map((h) => <option key={h} value={h}>{scheduleLabel(h)}</option>)}
      </Select>
      <p className="text-sm text-muted-foreground">{hours === 0 ? 'The crawler only runs when you press the button above.' : next ? `Next run ${new Date(next).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.` : 'The next run is scheduled after the current one.'}</p>
    </div>
  );
}

function ConnectExtension() {
  const toast = useToast();
  const [token, setToken] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { selfhost().getToken().then(setToken).catch(() => setError('The token could not be read.')); }, []);
  const rotate = async () => {
    try { setToken(await selfhost().rotateToken()); setShown(true); setConfirming(false); toast('New token created. Paste it into the extension again.', 'success'); }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not rotate the token.', 'error'); }
  };
  const row = 'flex flex-wrap items-center gap-2 rounded-xs border border-border-strong bg-card px-3.5 py-2';
  return (
    <div className="space-y-3">
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        <li>Open the CareerAgent extension, then Settings, and pick <span className="text-foreground">My own server</span>.</li>
        <li>Paste the server address and the token below, and press Test.</li>
      </ol>
      <div>
        <p className="mb-1 text-sm font-medium text-foreground">Server address</p>
        <div className={row}><code className="min-w-0 flex-1 truncate font-mono text-sm">{EXTENSION_URL}</code><CopyButton text={EXTENSION_URL} label="Copy the server address" /></div>
      </div>
      <div>
        <p className="mb-1 text-sm font-medium text-foreground">Token</p>
        <div className={row}>
          <code className="min-w-0 flex-1 truncate font-mono text-sm" data-testid="ext-token">{error || (token ? (shown ? token : `${token.slice(0, 6)}${'•'.repeat(16)}`) : '…')}</code>
          {token && (
            <>
              <Button size="sm" variant="ghost" onClick={() => setShown((v) => !v)} aria-label={shown ? 'Hide the token' : 'Show the token'} aria-pressed={shown}>{shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}{shown ? 'Hide' : 'Show'}</Button>
              <CopyButton text={token} label="Copy the token" />
            </>
          )}
        </div>
      </div>
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Every connected extension stops working until it gets the new token.</span>
          <Button size="sm" variant="danger" onClick={rotate}>Rotate now</Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
        </div>
      ) : (
        <Button size="sm" onClick={() => setConfirming(true)}><RefreshCw aria-hidden />Rotate token</Button>
      )}
    </div>
  );
}

/** Settings → Self-host: everything the hosted site's account pages do for a local install. Anchored at #selfhost. */
export function SelfhostSettings() {
  return (
    <div id="selfhost" className="scroll-mt-4">
      <Section id="sh-ai" title="AI provider" description="Tailoring, match scores, cover letters and resume chat call this provider with your own key or local model. Nothing goes through our servers.">
        <AiForm />
      </Section>
      <Section id="sh-boards" title="Company boards" description="The career pages your crawler reads. Pick the sets you care about, or search for single companies.">
        <BoardPicker />
      </Section>
      <Section id="sh-crawl" title="Crawling" description="How often your jobs refresh, and what each run found.">
        <div className="space-y-5">
          <CrawlControl />
          <Schedule />
          <RunsTable />
        </div>
      </Section>
      <Section id="sh-enrich" title="Enrichment & embeddings" description="Optional, off by default. Lets AI read each job and turns jobs into vectors for better matching. Both run in the background and never slow down crawling or search.">
        <EnrichmentSettings />
      </Section>
      <Section id="sh-extension" title="Connect the extension" description="The browser extension fills applications from your profile. Point it at this server.">
        <ConnectExtension />
      </Section>
      <Section id="sh-telemetry" title="Telemetry" description="What this server sends, and how to stop it.">
        <div className="space-y-2 text-sm text-muted-foreground max-w-prose">
          <p>Once a week your server sends one anonymous note to api.careeragent.fyi: a random install id, the app version, the kind of AI provider (such as “gemini”, never a key), how many boards you picked, how many jobs are open, and how many crawls ran that week.</p>
          <p>No resume, profile, job content, key, or address is included, and no IP is stored. This page loads no analytics scripts.</p>
          <p>To turn it off, set <code className="rounded-xs bg-muted px-1.5 py-0.5 font-mono text-foreground">TELEMETRY=off</code> in your <code className="rounded-xs bg-muted px-1.5 py-0.5 font-mono text-foreground">.env</code> file and restart the stack.</p>
        </div>
      </Section>
    </div>
  );
}
