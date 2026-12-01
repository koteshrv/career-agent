import React from 'react';
import { CheckCircle2, AlertTriangle } from 'lucide-react';
import { saveModeConfig } from '../lib/storage';
import { Button, Field, inputClass } from './ui';
import { DEFAULT_LOCAL_URL, PRESETS, connectAllowed, normalizeBase, presetById, presetOf, providerBase, requestOrigins, sanitizeModeConfig, validToken, type Mode, type ModeConfig, type PresetId } from '../lib/mode';
import { KNOWN_PROVIDER_HOSTS } from '../lib/mode';
import { listModels } from '../lib/providers';
import { testByok, testCloud, testLocal, type TestResult } from '../lib/modetest';
import type { Connection } from '../types';

const BRIDGE_DOCS = 'https://careeragent.fyi/docs/ai-options#use-your-cli-subscription-the-bridge';

/** A shell command with a Copy button. */
const CopyCommand: React.FC<{ label: string; command: string }> = ({ label, command }) => {
  const [done, setDone] = React.useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(command); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* clipboard blocked: the command is selectable */ } };
  return (
    <div className="flex items-center gap-1.5">
      <code className="min-w-0 flex-1 select-all truncate rounded bg-background px-1.5 py-1 font-mono text-[11px] text-foreground" title={label}>{command}</code>
      <Button size="sm" variant="secondary" type="button" onClick={copy} aria-label={`Copy: ${label}`}>{done ? 'Copied' : 'Copy'}</Button>
    </div>
  );
};

const TABS: Array<{ mode: Mode; label: string; blurb: string }> = [
  { mode: 'cloud', label: 'CareerAgent', blurb: 'Your CareerAgent account: job index, fit scores, AI included in your plan.' },
  { mode: 'local', label: 'My server', blurb: 'A CareerAgent server you run yourself (Docker). Your data and AI key stay on your machine.' },
  { mode: 'byok', label: 'My AI key', blurb: 'No server and no account. The extension calls your AI provider directly. Autofill, answer drafts, resume attach and the pipeline work; the job index and fit scores do not.' },
];

/** The mode switcher and its connection test, at the top of Settings. Picking a mode asks for the browser access it needs, in the click. */
export const ModeSettings: React.FC<{ config: ModeConfig; connection: Connection; onChange: (c: ModeConfig) => void }> = ({ config, connection, onChange }) => {
  const [draft, setDraft] = React.useState(config);
  const [result, setResult] = React.useState<TestResult | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => setDraft(config), [config]);

  const commit = async (next: ModeConfig, test: boolean): Promise<void> => {
    setBusy(true);
    setResult(null);
    try {
      const clean = sanitizeModeConfig(next);
      // Anything the form could not keep (a bad URL, a token without cas_) is said, not silently replaced.
      if (next.mode === 'local' && (!normalizeBase(next.local.baseUrl) || (next.local.token && !validToken(next.local.token)))) {
        setResult({ ok: false, message: !normalizeBase(next.local.baseUrl) ? 'The address must start with http://localhost, http://127.0.0.1 or https://.' : 'The token starts with cas_. Copy it again from your server.' });
        return;
      }
      if (next.mode === 'byok') {
        const base = providerBase(clean.byok);
        if (next.byok.baseUrl && !normalizeBase(next.byok.baseUrl)) { setResult({ ok: false, message: 'The base URL must be https://… (or http://localhost for a local model).' }); return; }
        if (!connectAllowed(base)) {
          setResult({ ok: false, message: `The extension can only reach ${KNOWN_PROVIDER_HOSTS.join(', ')} and localhost. For another provider, run it behind a local proxy (LiteLLM, Ollama, the CLI bridge) and use its http://localhost address.` });
          return;
        }
      }
      if (!(await requestOrigins(clean))) { setResult({ ok: false, message: 'The browser did not grant access to that address, so the extension cannot reach it. Choose again and allow it.' }); return; }
      await saveModeConfig(clean);
      onChange(clean);
      if (test) setResult(clean.mode === 'local' ? await testLocal(clean.local) : clean.mode === 'byok' ? await testByok(clean.byok) : await testCloud(connection));
    } finally {
      setBusy(false);
    }
  };

  const pick = (mode: Mode) => commit({ ...draft, mode }, false);
  const setLocal = (p: Partial<ModeConfig['local']>) => setDraft({ ...draft, local: { ...draft.local, ...p } });
  const setByok = (p: Partial<ModeConfig['byok']>) => setDraft({ ...draft, byok: { ...draft.byok, ...p } });
  const preset = presetOf(draft.byok);
  const [models, setModels] = React.useState<string[]>([]);
  const [modelNote, setModelNote] = React.useState('');
  // Models depend on the provider and key: asked for on a click (the browser only shows its access prompt for a click), then offered in the Model box.
  const getModels = async () => {
    setModelNote('Loading models…');
    const base = providerBase(draft.byok);
    if (!draft.byok.apiKey && !preset.keyOptional) return setModelNote('Enter your key first.');
    if (!connectAllowed(base) || !(await requestOrigins(sanitizeModeConfig({ ...draft, mode: 'byok' })))) return setModelNote('The browser did not allow access to that address.');
    const list = await listModels(draft.byok);
    setModels(list);
    setModelNote(list.length ? `${list.length} models loaded. Pick one from the Model box.` : 'No models came back. Check the key and the address, or type the model name yourself.');
  };
  const cur = draft.byok.model || preset.model;
  const modelOptions = models.length ? (models.includes(cur) ? models : [cur, ...models]) : [cur];
  React.useEffect(() => { setModels([]); setModelNote(''); }, [preset.id]);
  const changePreset = (id: PresetId) => {
    const p = presetById(id);
    // A preset at its provider's own default address keeps the base URL empty, like before.
    setByok({ kind: p.kind, model: p.model, baseUrl: p.id === 'custom' ? 'https://' : p.baseUrl === presetById('gemini').baseUrl || p.baseUrl === presetById('anthropic').baseUrl ? '' : p.baseUrl });
  };
  const blurb = TABS.find((t) => t.mode === config.mode)!.blurb;

  return (
    <section className="space-y-2.5 rounded-lg border border-border bg-card p-3.5" aria-labelledby="mode">
      <h3 id="mode" className="text-xs font-medium text-foreground">How the extension runs</h3>
      <div role="radiogroup" aria-label="Mode" className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
        {TABS.map((t) => (
          <button key={t.mode} type="button" role="radio" aria-checked={config.mode === t.mode} disabled={busy} onClick={() => pick(t.mode)} className={`h-8 cursor-pointer rounded-md text-[12px] font-medium ${config.mode === t.mode ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
            {t.label}
          </button>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">{blurb}</p>

      {config.mode === 'local' && (
        <div className="space-y-2">
          <Field label="Server address">
            <input className={inputClass} value={draft.local.baseUrl} onChange={(e) => setLocal({ baseUrl: e.target.value })} placeholder={DEFAULT_LOCAL_URL} spellCheck={false} autoComplete="off" />
          </Field>
          <Field label="Token" hint="From your server: Settings → Self-host. It starts with cas_ and stays in this browser.">
            <input className={inputClass} type="password" value={draft.local.token} onChange={(e) => setLocal({ token: e.target.value.trim() })} placeholder="cas_…" spellCheck={false} autoComplete="off" />
          </Field>
        </div>
      )}

      {config.mode === 'byok' && (
        <div className="space-y-2">
          <Field label="Provider">
            <select className={inputClass} value={preset.id} onChange={(e) => changePreset(e.target.value as PresetId)}>
              {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </Field>
          {preset.id === 'bridge' && (
            <div className="space-y-1.5 rounded-md bg-muted p-2 text-[11px] text-muted-foreground">
              <p>Runs on this computer with the Claude Code or Antigravity you already pay for. In the career-agent folder:</p>
              <CopyCommand label="Start it" command="node bridge/bridge.mjs" />
              <CopyCommand label="Show the token" command="node bridge/bridge.mjs --show-token" />
              <p>Paste the token below as the API key. <a href={BRIDGE_DOCS} target="_blank" rel="noreferrer" className="text-primary hover:underline">Read more</a></p>
            </div>
          )}
          <Field label={preset.keyOptional ? 'API key (optional)' : 'API key'} hint="Stays in this browser; sent only to the provider.">
            <input className={inputClass} type="password" value={draft.byok.apiKey} onChange={(e) => setByok({ apiKey: e.target.value })} placeholder={preset.keyHint} spellCheck={false} autoComplete="off" />
          </Field>
          {preset.keyUrl && (
            <a href={preset.keyUrl} target="_blank" rel="noreferrer" className="block text-[11px] text-primary hover:underline">
              Get a key at {new URL(preset.keyUrl).hostname}
            </a>
          )}
          {preset.id === 'custom' && (
            <Field label="Base URL" hint="Any OpenAI-compatible endpoint: https://… or http://localhost:…/v1">
              <input className={inputClass} value={draft.byok.baseUrl} onChange={(e) => setByok({ baseUrl: e.target.value })} placeholder="https://api.example.com/v1" spellCheck={false} autoComplete="off" />
            </Field>
          )}
          <Field label="Model" hint={modelNote || 'Click Get models to load what this key can use.'}>
            <div className="flex gap-1.5">
              <select className={`${inputClass} min-w-0 flex-1 disabled:opacity-50`} disabled={!models.length} value={draft.byok.model} onChange={(e) => setByok({ model: e.target.value })} aria-label="Model">
                {modelOptions.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              <Button size="sm" variant="secondary" type="button" onClick={getModels}>Get models</Button>
            </div>
          </Field>
          <p className="rounded-md bg-muted p-2 text-[11px] text-muted-foreground">
            When you autofill, the form's questions go to this provider. To draft answers it also gets the job's title, company and excerpt, and your profile summary, skills, work history and resume text. Never your contact details or demographics.
          </p>
        </div>
      )}

      {config.mode !== 'cloud' && (
        <p className="text-[11px] text-muted-foreground">
          {config.mode === 'local' ? 'Fit scores and the job index come from your server.' : 'Hidden in this mode: fit scores, the job index, account resumes and credits.'}
        </p>
      )}

      <div className="flex gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => commit(draft, true)}>
          {busy ? 'Testing' : config.mode === 'cloud' ? 'Test connection' : 'Save and test'}
        </Button>
      </div>
      {result && (
        <p role="status" className={`flex items-start gap-1.5 text-[11px] ${result.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-destructive'}`}>
          {result.ok ? <CheckCircle2 className="mt-px size-3.5 shrink-0" /> : <AlertTriangle className="mt-px size-3.5 shrink-0" />}
          <span>{result.message}</span>
        </p>
      )}
    </section>
  );
};
