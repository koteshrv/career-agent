import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, Copy as CopyIcon } from 'lucide-react';
import { Page } from '../components/ui/page';
import { CompanyLogo } from '../components/CompanyLogo';
import { cn } from '../lib/utils';

export const MCP_URL = 'https://api.careeragent.fyi/v1/mcp';
/** ponytail: no "Add to ChatGPT" link until the app is approved; set this to the listing URL then and the button appears. */
const CHATGPT_APP_URL: string | null = null;

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

/** A copyable block. Falls back to a visible message when the browser refuses clipboard access. */
function Copy({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'err'>('idle');
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setState('ok'); } catch { setState('err'); }
    setTimeout(() => setState('idle'), 2000);
  };
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-3 py-1.5">
        <span className="text-xs text-muted-foreground">{label}</span>
        <button type="button" onClick={copy} className="inline-flex min-h-9 items-center gap-1.5 rounded-xs px-2 text-xs text-foreground hover:bg-muted" aria-label={`Copy ${label}`}>
          {state === 'ok' ? <Check className="size-3.5 text-success" /> : <CopyIcon className="size-3.5" />}
          {state === 'ok' ? 'Copied' : state === 'err' ? 'Select and copy' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground"><code>{text}</code></pre>
      <span role="status" className="sr-only">{state === 'ok' ? 'Copied to clipboard' : ''}</span>
    </div>
  );
}

const Step = ({ n, children }: { n: number; children: React.ReactNode }) => (
  <li className="flex gap-3">
    <span aria-hidden="true" className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border border-border-strong text-xs tabular-nums text-foreground">{n}</span>
    <div className="min-w-0 flex-1 text-base leading-relaxed text-muted-foreground [&_strong]:font-medium [&_strong]:text-foreground">{children}</div>
  </li>
);

type Client = { id: string; name: string; logo: string; steps: React.ReactNode };

const CLIENTS: Client[] = [
  { id: 'claude', name: 'Claude', logo: 'Anthropic', steps: (
    <>
      <Step n={1}>Open <strong>Settings</strong>, then <strong>Connectors</strong>, then <strong>Add custom connector</strong>.</Step>
      <Step n={2}>Paste the server URL. No sign-in is needed.<div className="mt-2"><Copy text={MCP_URL} label="Server URL" /></div></Step>
      <Step n={3}>Start a chat and ask for jobs.</Step>
    </>
  ) },
  { id: 'chatgpt', name: 'ChatGPT', logo: 'OpenAI', steps: (
    <>
      {CHATGPT_APP_URL ? <Step n={1}><a href={CHATGPT_APP_URL} target="_blank" rel="noreferrer" className={a}>Add CareerAgent to ChatGPT</a></Step> : (
        <Step n={1}>In ChatGPT, open <strong>Settings</strong>, then <strong>Apps</strong> (or Connectors), then <strong>Advanced settings</strong>, and turn on <strong>Developer mode</strong>. A one-click “Add to ChatGPT” link is coming once the app is approved.</Step>
      )}
      <Step n={2}>Choose <strong>Create</strong>, paste the server URL and set authentication to <strong>None</strong>.<div className="mt-2"><Copy text={MCP_URL} label="Server URL" /></div></Step>
      <Step n={3}>In a new chat, add CareerAgent from the <strong>+</strong> menu and ask for jobs. Developer mode may need a paid plan, and on Business or Enterprise an admin may have to allow it.</Step>
    </>
  ) },
  { id: 'claude-code', name: 'Claude Code', logo: 'Anthropic', steps: (
    <>
      <Step n={1}>Run this in a terminal.<div className="mt-2"><Copy text={`claude mcp add --transport http careeragent ${MCP_URL}`} label="Command" /></div></Step>
      <Step n={2}>Ask Claude Code for jobs in plain words.</Step>
    </>
  ) },
  { id: 'cursor', name: 'Cursor', logo: 'Cursor', steps: (
    <>
      <Step n={1}>Add this to <strong>~/.cursor/mcp.json</strong>, or the project’s <strong>.cursor/mcp.json</strong>.<div className="mt-2"><Copy text={JSON.stringify({ mcpServers: { careeragent: { url: MCP_URL } } }, null, 2)} label="mcp.json" /></div></Step>
      <Step n={2}>Restart Cursor and ask for jobs.</Step>
    </>
  ) },
  { id: 'vscode', name: 'VS Code', logo: 'Microsoft', steps: (
    <>
      <Step n={1}>Add this to <strong>.vscode/mcp.json</strong>.<div className="mt-2"><Copy text={JSON.stringify({ servers: { careeragent: { type: 'http', url: MCP_URL } } }, null, 2)} label="mcp.json" /></div></Step>
      <Step n={2}>Open Copilot Chat in agent mode and ask for jobs.</Step>
    </>
  ) },
  { id: 'other', name: 'Other', logo: '', steps: (
    <>
      <Step n={1}>Anything that speaks streamable HTTP MCP takes the same URL.<div className="mt-2"><Copy text={MCP_URL} label="Server URL" /></div></Step>
      <Step n={2}>A client that only runs local commands can bridge it with mcp-remote.<div className="mt-2"><Copy text={`npx -y mcp-remote ${MCP_URL}`} label="Command" /></div></Step>
    </>
  ) },
];

const PROMPTS = [
  'Remote backend roles in Europe posted this week',
  'React jobs in Berlin or London, 3 to 5 years',
  'Data analyst openings in Bengaluru at product companies',
  'Which companies in Singapore are hiring DevOps engineers?',
];

const TOOLS: [string, string][] = [
  ['search_jobs', 'Find open roles by words, company, location, work mode or how recently posted.'],
  ['get_job', 'One posting’s details.'],
  ['search_companies', 'Find companies CareerAgent indexes.'],
  ['company_insights', 'What CareerAgent knows about hiring at one company.'],
];

function Connect({ initial }: { initial: string }) {
  const [params, setParams] = useSearchParams();
  const id = params.get('client') ?? initial;
  const client = CLIENTS.find((c) => c.id === id) ?? CLIENTS[0];
  return (
    <Page>
      <header className="mx-auto max-w-[60ch] pt-4 text-center">
        <h1 className="text-balance text-4xl font-semibold tracking-tight text-foreground">Search jobs from your AI assistant</h1>
        <p className="mt-3 text-lg leading-relaxed text-muted-foreground">Connect CareerAgent once, then ask in plain words. It searches {`the index of jobs taken straight from company career sites, worldwide`}. Free, read-only, no account.</p>
      </header>

      <div role="tablist" aria-label="Your assistant" className="mx-auto mt-8 flex flex-wrap justify-center gap-2">
        {CLIENTS.map((c) => (
          <button
            key={c.id} role="tab" aria-selected={c.id === client.id} type="button"
            onClick={() => setParams({ client: c.id }, { replace: true })}
            className={cn('inline-flex h-11 items-center gap-2 rounded-full border px-4 text-sm transition-colors', c.id === client.id ? 'border-foreground bg-foreground text-background' : 'border-border bg-card text-foreground hover:bg-muted')}
          >
            {c.logo && <CompanyLogo name={c.logo} size={20} className="size-5 rounded-full" />}
            {c.name}
          </button>
        ))}
      </div>

      <section aria-label={`Set up ${client.name}`} className="mx-auto mt-6 max-w-[720px] rounded-xl border border-border bg-card p-5 sm:p-7">
        <h2 className="text-xl font-medium text-foreground">Set up {client.name}</h2>
        <ol className="mt-5 space-y-5">{client.steps}</ol>
      </section>

      <section className="mx-auto mt-14 max-w-[900px]">
        <h2 className="text-center text-2xl font-semibold tracking-tight text-foreground">Then try asking</h2>
        <ul className="mt-5 grid gap-3 sm:grid-cols-2">
          {PROMPTS.map((p) => <li key={p} className="rounded-lg border border-border bg-card px-4 py-3 text-base text-foreground">“{p}”</li>)}
        </ul>
      </section>

      <section className="mx-auto mt-14 max-w-[900px]">
        <h2 className="text-center text-2xl font-semibold tracking-tight text-foreground">What it can do</h2>
        <dl className="mt-5 grid gap-3 sm:grid-cols-2">
          {TOOLS.map(([n, d]) => (
            <div key={n} className="rounded-lg border border-border bg-card px-4 py-3">
              <dt className="font-mono text-sm text-foreground">{n}</dt>
              <dd className="mt-1 text-base text-muted-foreground">{d}</dd>
            </div>
          ))}
        </dl>
        <ul className="mx-auto mt-8 max-w-[720px] list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
          <li>It only reads: it cannot save jobs, apply, or touch your pipeline. It never sees your resume or profile, so it does not score matches; for that, <Link to="/jobs" className={a}>use CareerAgent</Link> directly.</li>
          <li>Your assistant sends the search terms it builds from your question to CareerAgent, as any search does. See the <Link to="/privacy" className={a}>privacy policy</Link>.</li>
          <li>Results per search are capped and requests are rate limited per IP address; wait a minute and retry. Assistants can get things wrong, so open the posting to check it.</li>
        </ul>
      </section>
    </Page>
  );
}

/** /chatgpt: the same page, opened on ChatGPT. */
export const Chatgpt = () => <Connect initial="chatgpt" />;
/** /mcp */
export const Mcp = () => <Connect initial="claude" />;
