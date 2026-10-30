import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Page, PageHeader, Section } from '../components/ui/page';

export const MCP_URL = 'https://api.careeragent.fyi/v1/mcp';
/** ponytail: no "Add to ChatGPT" link until the app is approved; set this to the listing URL then and the button appears. */
const CHATGPT_APP_URL: string | null = null;

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';
const li = 'text-sm text-muted-foreground';
const strong = 'text-foreground';

/** A copyable block. Falls back to a visible error when the browser refuses clipboard access. */
function Copy({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'err'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('ok');
    } catch {
      setState('err');
    }
    setTimeout(() => setState('idle'), 2000);
  };
  return (
    <div className="mt-2 rounded-md border border-border bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">
        <span className="text-xs text-muted-foreground">{label}</span>
        <button type="button" onClick={copy} className="min-h-9 rounded-xs px-2 text-xs text-foreground hover:bg-muted" aria-label={`Copy ${label}`}>
          {state === 'ok' ? 'Copied' : state === 'err' ? 'Select and copy' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground"><code>{text}</code></pre>
      <span role="status" className="sr-only">{state === 'ok' ? 'Copied to clipboard' : ''}</span>
    </div>
  );
}

const PROMPTS = [
  'React jobs in Bengaluru, 3 to 5 years, hybrid',
  'Remote backend roles in India that were posted this week',
  'Data analyst openings in Pune or Hyderabad at product companies',
  'Which companies in Chennai are hiring DevOps engineers?',
];

/** /chatgpt */
export function Chatgpt() {
  return (
    <Page>
      <PageHeader title="Search jobs from ChatGPT" description="Ask in plain words and ChatGPT searches CareerAgent’s index of jobs, taken straight from company career sites, with a focus on India." />
      <Section title="Try asking">
        <ul className="space-y-2">
          {PROMPTS.map((p) => <li key={p} className="rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground">“{p}”</li>)}
        </ul>
      </Section>
      <Section title="Connect it">
        {CHATGPT_APP_URL ? (
          <a href={CHATGPT_APP_URL} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center rounded-md bg-primary px-4 text-sm text-primary-foreground">Add to ChatGPT</a>
        ) : (
          <p className="mb-4 rounded-md border border-dashed border-border-strong px-3 py-2 text-sm text-muted-foreground" data-placeholder="add-to-chatgpt">
            The one-click “Add to ChatGPT” link is coming once the app is approved. Until then, add it by hand:
          </p>
        )}
        <ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground marker:text-foreground">
          <li>In ChatGPT, open <strong className={strong}>Settings</strong>, then <strong className={strong}>Apps</strong> (or Connectors), then <strong className={strong}>Advanced settings</strong>, and turn on <strong className={strong}>Developer mode</strong>.</li>
          <li>Choose <strong className={strong}>Create</strong> and paste this server URL. Set authentication to <strong className={strong}>None</strong>.</li>
        </ol>
        <Copy text={MCP_URL} label="Server URL" />
        <ol start={3} className="mt-3 list-decimal space-y-2 pl-5 text-sm text-muted-foreground marker:text-foreground">
          <li>In a new chat, add CareerAgent from the <strong className={strong}>+</strong> menu and ask for jobs.</li>
        </ol>
        <p className="mt-3 text-sm text-muted-foreground">Menu names change; developer mode may need a paid ChatGPT plan, and on Business or Enterprise an admin may have to allow it.</p>
      </Section>
      <Section title="What it can and can’t do">
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
          <li>Searches open roles and companies, and reads a posting’s details.</li>
          <li>Needs no account, and changes nothing: it only reads. It can’t save jobs, apply, or write to your pipeline.</li>
          <li>Doesn’t see your resume or profile, so it doesn’t score matches. For that, <Link to="/jobs" className={a}>use CareerAgent</Link> directly.</li>
          <li>Results are capped per search and rate limited. ChatGPT can still get things wrong: open the posting to check it.</li>
        </ul>
      </Section>
      <p className="text-sm text-muted-foreground">Using Claude, Cursor or another tool? See the <Link to="/mcp" className={a}>MCP setup</Link>.</p>
    </Page>
  );
}

const HOSTS = [
  { name: 'Claude Desktop', note: 'Settings, Connectors, Add custom connector. Paste the URL; no sign-in.', code: MCP_URL, label: 'Server URL' },
  { name: 'Claude Code', note: 'Run in a terminal.', code: `claude mcp add --transport http careeragent ${MCP_URL}`, label: 'Command' },
  { name: 'Cursor', note: 'Add to ~/.cursor/mcp.json (or the project’s .cursor/mcp.json).', code: JSON.stringify({ mcpServers: { careeragent: { url: MCP_URL } } }, null, 2), label: 'mcp.json' },
  { name: 'VS Code', note: 'Add to .vscode/mcp.json.', code: JSON.stringify({ servers: { careeragent: { type: 'http', url: MCP_URL } } }, null, 2), label: 'mcp.json' },
  { name: 'Other clients', note: 'Anything that speaks streamable HTTP MCP takes the same URL. For a client that only runs local commands, bridge it with mcp-remote.', code: `npx -y mcp-remote ${MCP_URL}`, label: 'Command' },
];

const TOOLS: [string, string][] = [
  ['search_jobs', 'Find open roles by words, company, location, work mode or how recently posted.'],
  ['get_job', 'One posting’s details.'],
  ['search_companies', 'Find companies CareerAgent indexes.'],
  ['company_insights', 'What CareerAgent knows about hiring at one company.'],
];

/** /mcp */
export function Mcp() {
  return (
    <Page>
      <PageHeader title="Use CareerAgent in your AI tools" description="CareerAgent’s job search is available as an MCP server, so Claude, Cursor and other assistants can search it for you." />
      <Section title="Server" description="Public and read-only. No account or key.">
        <Copy text={MCP_URL} label="Server URL" />
      </Section>
      <Section title="Set up">
        <div className="space-y-6">
          {HOSTS.map((h) => (
            <div key={h.name}>
              <h3 className="text-sm font-medium text-foreground">{h.name}</h3>
              <p className={`mt-0.5 ${li}`}>{h.note}</p>
              <Copy text={h.code} label={h.label} />
            </div>
          ))}
        </div>
        <p className="mt-4 text-sm text-muted-foreground">Using ChatGPT? See <Link to="/chatgpt" className={a}>the ChatGPT page</Link>.</p>
      </Section>
      <Section title="Tools">
        <dl className="divide-y divide-border rounded-md border border-border">
          {TOOLS.map(([n, d]) => (
            <div key={n} className="flex flex-col gap-0.5 px-3 py-2 sm:flex-row sm:gap-4">
              <dt className="shrink-0 font-mono text-xs text-foreground sm:w-44">{n}</dt>
              <dd className={li}>{d}</dd>
            </div>
          ))}
        </dl>
      </Section>
      <Section title="Privacy and limits">
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
          <li>Read-only: nothing here can change data. Search needs no sign-in, and your resume and profile are never involved.</li>
          <li>Your assistant sends the search terms it builds from your question to CareerAgent, as any search does. See the <Link to="/privacy" className={a}>privacy policy</Link>.</li>
          <li>Results per search are capped, and requests are rate limited per IP address. Past the limit you get an error; wait a minute and retry.</li>
          <li>It lists public postings, not full application forms; follow the posting’s link to apply.</li>
        </ul>
      </Section>
    </Page>
  );
}
