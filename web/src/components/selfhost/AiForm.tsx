import { useState } from 'react';
import { mutate } from 'swr';
import { Check, ExternalLink, X } from 'lucide-react';
import { Button } from '../ui/button';
import { Field, Input } from '../ui/field';
import { useToast } from '../ui/toast';
import { cn } from '../../lib/utils';
import { selfhost, type AiTestResult } from '../../lib/selfhost';
import { AI_PRESETS, aiInput, aiProblem, presetById, presetFor, type PresetId } from '../../lib/selfhostAi';
import { useAiConfig } from './useSelfhost';

/** The AI provider form, shared by the setup wizard and Settings → Self-host. Test saves first, then runs a one-line completion on the server. */
export function AiForm({ onSaved }: { onSaved?: (configured: boolean) => void }) {
  const { data: cfg, mutate: reload } = useAiConfig();
  const toast = useToast();
  const [edit, setEdit] = useState<{ id: PresetId; baseUrl: string; model: string } | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [result, setResult] = useState<AiTestResult | null>(null);

  // Until the user edits, the form shows what the server holds.
  const held = cfg ? { id: presetFor(cfg), baseUrl: cfg.base_url ?? presetById(presetFor(cfg)).baseUrl, model: cfg.model ?? presetById(presetFor(cfg)).model } : { id: 'none' as PresetId, baseUrl: '', model: '' };
  const { id, baseUrl, model } = edit ?? held;
  const setBaseUrl = (v: string) => setEdit({ id, baseUrl: v, model });
  const setModel = (v: string) => setEdit({ id, baseUrl, model: v });

  const preset = presetById(id);
  const hasKey = Boolean(cfg?.has_key) && presetFor(cfg ?? { kind: 'none' }) === id;
  const fields = { baseUrl, model, apiKey };
  const problem = aiProblem(id, fields, hasKey);

  const choose = (next: PresetId) => {
    const p = presetById(next);
    setEdit({ id: next, baseUrl: p.baseUrl, model: p.model });
    setApiKey('');
    setResult(null);
  };

  const save = async (): Promise<boolean> => {
    try {
      await selfhost().putAi(aiInput(id, fields));
      setApiKey('');
      await Promise.all([reload(), mutate('selfhost:status')]);
      onSaved?.(id !== 'none');
      return true;
    } catch (e) {
      setResult({ ok: false, error: e instanceof Error ? e.message : 'Could not save.' });
      return false;
    }
  };
  const onSave = async () => {
    setBusy('save');
    setResult(null);
    if (await save()) toast(id === 'none' ? 'AI turned off.' : 'AI provider saved.', 'success');
    setBusy(null);
  };
  const onTest = async () => {
    setBusy('test');
    setResult(null);
    if (await save()) {
      try { setResult(await selfhost().testAi()); } catch (e) { setResult({ ok: false, error: e instanceof Error ? e.message : 'The test failed.' }); }
    }
    setBusy(null);
  };

  return (
    <div className="space-y-5">
      <div role="radiogroup" aria-label="AI provider" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {AI_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={p.id === id}
            onClick={() => choose(p.id)}
            className={cn('rounded-xs border px-3.5 py-2.5 text-left transition-colors cursor-pointer', p.id === id ? 'border-foreground bg-muted' : 'border-border-strong bg-card hover:bg-muted')}
          >
            <span className="block text-sm font-medium text-foreground">{p.label}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{p.hint}</span>
          </button>
        ))}
      </div>

      {preset.kind === 'none' ? (
        <p className="text-sm text-muted-foreground">
          Without an AI provider, tailored resumes, match scores, cover letters and resume chat are off. Searching, filters, companies, your pipeline and follow-ups all keep working. You can add one any time in Settings.
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {preset.kind === 'openai_compat' && (
            <Field label="Server address" hint={id === 'bridge' ? 'The bridge listens on port 8765 of this machine.' : 'The /v1 base URL, as the api container sees it.'} className="sm:col-span-2">
              <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://host.docker.internal:11434/v1" spellCheck={false} autoComplete="off" inputMode="url" />
            </Field>
          )}
          <Field label="Model">
            <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="model name" spellCheck={false} autoComplete="off" />
          </Field>
          {(preset.needsKey || preset.kind === 'openai_compat') && (
            <Field label={preset.keyLabel ?? (preset.needsKey ? 'API key' : 'API key (optional)')} hint={hasKey ? 'A key is saved. Leave blank to keep it.' : 'Stored encrypted on your machine, never shown again.'}>
              <Input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={hasKey ? '••••••••••••' : 'paste key'} autoComplete="off" spellCheck={false} />
            </Field>
          )}
          {preset.link && (
            <p className="sm:col-span-2 text-sm">
              <a href={preset.link.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-foreground underline underline-offset-4 decoration-border-strong hover:decoration-foreground">
                {preset.link.text}<ExternalLink className="size-3.5" aria-hidden />
              </a>
            </p>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={onSave} loading={busy === 'save'} disabled={!!problem || busy === 'test'}>Save</Button>
        {preset.kind !== 'none' && <Button onClick={onTest} loading={busy === 'test'} disabled={!!problem || busy === 'save'}>Test connection</Button>}
        {problem && <span className="text-sm text-muted-foreground">{problem}</span>}
        <span role="status" aria-live="polite" className="min-w-0 text-sm">
          {result?.ok && <span className="inline-flex items-center gap-1 text-foreground"><Check className="size-4" aria-hidden />Works{result.ms ? `, answered in ${result.ms} ms` : ''}.</span>}
          {result && !result.ok && <span className="inline-flex items-start gap-1 text-destructive"><X className="mt-0.5 size-4 shrink-0" aria-hidden /><span className="break-words">{result.error || 'The provider did not answer.'}</span></span>}
        </span>
      </div>
    </div>
  );
}
