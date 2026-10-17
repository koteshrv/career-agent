/**
 * AI provider configuration for selfhosted instances (GET/PUT /api/settings).
 * Ported from career-agent frontend/src/components/SettingsPage.tsx in this
 * repo's own visual language. SaaS builds never render this.
 */
import { useEffect, useState } from 'react';
import { Check, Lock, ShieldAlert, ShieldCheck } from 'lucide-react';
import { changedFields, get, put } from '../../lib/selfhosted/client';
import { Button } from '../ui/button';
import { Field, Input, Select, Textarea } from '../ui/field';
import { Section } from '../ui/page';
import { Skeleton } from '../ui/skeleton';
import { useToast } from '../ui/toast';
import { cn } from '../../lib/utils';

/** Only the fields this page edits; the rest of /api/settings rides along untouched. */
export interface LocalSettings {
  ai_mode?: string;
  gemini_api_key?: string | null;
  gemini_model?: string | null;
  cerebras_api_key?: string | null;
  cerebras_model?: string | null;
  ollama_url?: string | null;
  ollama_model?: string | null;
  custom_guidelines?: string | null;
  [key: string]: unknown;
}

const CLIS = [
  ['cli_claude', 'Claude Code (claude)'],
  ['cli_gemini', 'Gemini CLI (gemini)'],
  ['cli_agy', 'Antigravity CLI (agy)'],
  ['cli_codex', 'Codex CLI (codex)'],
  ['cli_copilot', 'GitHub Copilot CLI (copilot)'],
  ['cli_opencode', 'OpenCode (opencode)'],
  ['cli_qwen', 'Qwen CLI (qwen)'],
  ['cli_grok', 'Grok CLI (grok)'],
  ['cli_kimi', 'Kimi CLI (kimi)'],
] as const;

type NoteTone = 'warn' | 'ok' | 'private' | 'info';

function Note({ tone, children }: { tone: NoteTone; children: React.ReactNode }) {
  const Icon = tone === 'warn' ? ShieldAlert : tone === 'private' ? Lock : ShieldCheck;
  return (
    <p
      className={cn(
        'flex items-start gap-2 rounded-sm border px-3 py-2.5 text-sm',
        tone === 'warn' && 'border-warning/30 bg-warning-soft text-foreground',
        tone === 'ok' && 'border-success/30 bg-success-soft text-foreground',
        tone === 'private' && 'border-border-strong bg-muted text-foreground',
        tone === 'info' && 'border-border bg-muted text-muted-foreground'
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

export function AiSettings() {
  const toast = useToast();
  const [s, setS] = useState<LocalSettings | null>(null);
  const [loaded, setLoaded] = useState<LocalSettings>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    get<LocalSettings>('/api/settings')
      .then((v) => { setS(v); setLoaded(v); })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const set = (patch: Partial<LocalSettings>) => setS((prev) => (prev ? { ...prev, ...patch } : prev));

  const save = async () => {
    if (!s) return;
    setSaving(true);
    try {
      const saved = await put<LocalSettings>('/api/settings', changedFields(loaded, s));
      setS(saved);
      setLoaded(saved);
      toast('AI settings saved', 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (error) {
    return (
      <Section id="ai" title="AI provider" panel>
        <Note tone="warn">Could not load settings from the local backend: {error}</Note>
      </Section>
    );
  }
  if (!s) {
    return (
      <Section id="ai" title="AI provider" panel>
        <div className="space-y-3">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      </Section>
    );
  }

  const mode = s.ai_mode || 'gemini';
  const isCli = mode.startsWith('cli_');

  return (
    <Section
      id="ai"
      title="AI provider"
      description="Which model scores jobs and writes your materials. Keys are stored encrypted in your local database and never leave this machine except to the provider you pick."
      panel
      actions={
        <Button variant="primary" onClick={save} disabled={saving}>
          <Check />
          {saving ? 'Saving' : 'Save'}
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label="Mode">
          <Select value={mode} onChange={(e) => set({ ai_mode: e.target.value })}>
            <optgroup label="Cloud providers">
              <option value="gemini">Google Gemini</option>
              <option value="cerebras">Cerebras Cloud</option>
            </optgroup>
            <optgroup label="Local CLIs (no API key)">
              {CLIS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </optgroup>
            <optgroup label="Local server">
              <option value="ollama">Ollama</option>
            </optgroup>
          </Select>
        </Field>

        {mode === 'gemini' && (
          <>
            <Field label="Gemini API key" hint="From aistudio.google.com. Stored encrypted.">
              <Input
                type="password"
                autoComplete="off"
                value={s.gemini_api_key ?? ''}
                onChange={(e) => set({ gemini_api_key: e.target.value })}
                placeholder="AIza..."
              />
            </Field>
            <Field label="Models" hint="Comma-separated fallback chain, tried left to right when one is rate limited.">
              <Input
                className="font-mono text-sm"
                value={s.gemini_model ?? ''}
                onChange={(e) => set({ gemini_model: e.target.value })}
                placeholder="gemini-2.5-flash, gemini-flash-latest, gemini-2.5-pro"
              />
            </Field>
            <Note tone="warn">
              Google's free tier may train on your prompts and outputs. Use a paid key, Cerebras or a local CLI if that matters.
            </Note>
          </>
        )}

        {mode === 'cerebras' && (
          <>
            <Field label="Cerebras API key" hint="From cloud.cerebras.ai. Stored encrypted.">
              <Input
                type="password"
                autoComplete="off"
                value={s.cerebras_api_key ?? ''}
                onChange={(e) => set({ cerebras_api_key: e.target.value })}
                placeholder="csk-..."
              />
            </Field>
            <Field label="Model" hint="Developer tier: qwen-3-235b-a22b-instruct-2507 (fast) or gpt-oss-120b (higher reasoning, 5 rpm).">
              <Input
                className="font-mono text-sm"
                value={s.cerebras_model ?? ''}
                onChange={(e) => set({ cerebras_model: e.target.value })}
                placeholder="llama3.1-8b"
              />
            </Field>
            <Note tone="ok">
              Cerebras does not retain or train on customer prompts and outputs. See{' '}
              <a href="https://www.cerebras.ai/policies" target="_blank" rel="noreferrer" className="underline underline-offset-2">
                their policies
              </a>
              .
            </Note>
          </>
        )}

        {isCli && (
          <Note tone="private">
            The backend shells out to <code className="font-mono">{mode.replace('cli_', '')}</code> on this machine, so it must be
            installed and already signed in. No API key is read from here.
          </Note>
        )}

        {mode === 'ollama' && (
          <>
            <Field label="Ollama server URL">
              <Input
                className="font-mono text-sm"
                value={s.ollama_url ?? ''}
                onChange={(e) => set({ ollama_url: e.target.value })}
                placeholder="http://localhost:11434"
              />
            </Field>
            <Field label="Model" hint="Pull it first: ollama pull llama3.1">
              <Input
                className="font-mono text-sm"
                value={s.ollama_model ?? ''}
                onChange={(e) => set({ ollama_model: e.target.value })}
                placeholder="llama3"
              />
            </Field>
            <Note tone="warn">
              These values are saved, but the backend's generation router does not call Ollama yet — generation will fall through to
              Gemini. Pick a local CLI for a fully offline run today.
            </Note>
          </>
        )}

        <Field
          label="Custom tailoring guidelines"
          hint="Appended to every resume, cover letter and cold email prompt."
        >
          <Textarea
            rows={4}
            value={s.custom_guidelines ?? ''}
            onChange={(e) => set({ custom_guidelines: e.target.value })}
            placeholder="Keep job titles exactly as written. Favour system design and scaling bullets. No corporate jargon."
          />
        </Field>
      </div>
    </Section>
  );
}
