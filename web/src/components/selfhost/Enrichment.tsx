import { useState } from 'react';
import useSWR, { mutate } from 'swr';
import { AlertTriangle, Check, Sparkles, X } from 'lucide-react';
import { Button } from '../ui/button';
import { Field, Input, Select } from '../ui/field';
import { Spinner } from '../ui/skeleton';
import { useToast } from '../ui/toast';
import { selfhost } from '../../lib/selfhost';
import { duration } from '../../lib/crawlProgress';
import {
  approxTokens, EMBED_CHOICES, embedChoice, embedProblem, enrichEstimate, enrichPhaseText, enrichProblem,
  type EmbedKind, type EmbedTestResult, type EnrichProgress, type EnrichScope,
} from '../../lib/enrichment';
import { cn, fmtNum } from '../../lib/utils';
import { useAiConfig, useNow, useSelfhostStatus } from './useSelfhost';

const useEnrichment = () => useSWR('selfhost:enrichment', () => selfhost().getEnrichment());
const refresh = () => Promise.all([mutate('selfhost:enrichment'), mutate('selfhost:status')]);

function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className="inline-flex cursor-pointer select-none items-center gap-2 text-sm font-medium text-foreground">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-foreground" />
      {label}
    </label>
  );
}

/** The live block of an enrichment or embedding run, in the same look as the crawl's. */
export function EnrichProgressBlock({ progress, pending, now }: { progress: EnrichProgress; pending?: number | null; now: number }) {
  const pct = progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : null;
  const running = progress.phase === 'enriching' || progress.phase === 'embedding';
  return (
    <div className="space-y-3 rounded-xs border border-border-strong bg-card p-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p role="status" aria-live="polite" className="text-sm font-medium text-foreground">{enrichPhaseText(progress)}</p>
        {running && <p className="text-sm tabular-nums text-muted-foreground">{duration(now - Date.parse(progress.started_at))}</p>}
      </div>
      {running && (
        <div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={progress.phase === 'embedding' ? 'Jobs embedded' : 'Jobs enriched'}
            {...(pct === null ? {} : { 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct })}>
            {pct === null
              ? <div className="h-full w-1/3 animate-pulse rounded-full bg-foreground/50" />
              : <div className="h-full rounded-full bg-foreground/70 transition-[width] duration-500" style={{ width: `${Math.max(pct, 2)}%` }} />}
          </div>
          <p className="mt-1 text-xs tabular-nums text-muted-foreground">
            {fmtNum(progress.done)} of {fmtNum(progress.total)} {progress.phase === 'embedding' ? 'embedded' : 'enriched'} in this run
            {pending !== undefined && pending !== null ? ` · ${fmtNum(pending)} still pending` : ''}
            {progress.tokens_in + progress.tokens_out > 0 ? ` · ${approxTokens(progress.tokens_in)} tokens in, ${approxTokens(progress.tokens_out)} out` : ''}
          </p>
        </div>
      )}
      {progress.backoff_until && Date.parse(progress.backoff_until) > now && (
        <p className="text-xs text-muted-foreground">Trying again in {duration(Date.parse(progress.backoff_until) - now)}.</p>
      )}
      {progress.errors.length > 0 && (
        <ol className="space-y-0.5 border-t border-border pt-2.5 text-xs text-muted-foreground" aria-label="Recent enrichment errors">
          {[...progress.errors].reverse().map((e, i) => <li key={`${e.at}-${i}`} className="break-words">{e.text}</li>)}
        </ol>
      )}
    </div>
  );
}

/** Settings > Self-host > Enrichment & embeddings: both optional and off by default. */
export function EnrichmentSettings() {
  const { data, error, mutate: reload } = useEnrichment();
  const { data: status } = useSelfhostStatus();
  const { data: ai } = useAiConfig();
  const toast = useToast();
  const [form, setForm] = useState<{ batch: string; cap: string; scope: EnrichScope } | null>(null);
  const [emb, setEmb] = useState<{ kind: EmbedKind; baseUrl: string; model: string } | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [test, setTest] = useState<EmbedTestResult | null>(null);
  const now = useNow(!!(status?.enrichment ?? data?.status)?.progress);

  if (error) return <p role="alert" className="text-sm text-destructive">Could not load the enrichment settings.</p>;
  if (!data) return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />Loading</p>;

  const st = status?.enrichment ?? data.status;
  const f = form ?? { batch: String(data.enrich.batch_size), cap: String(data.enrich.daily_cap), scope: data.enrich.scope };
  const e = emb ?? { kind: data.embed.kind, baseUrl: data.embed.base_url ?? embedChoice(data.embed.kind).baseUrl, model: data.embed.model || embedChoice(data.embed.kind).model };
  const batch = Number(f.batch), cap = Number(f.cap);
  const numbersProblem = enrichProblem(batch, cap);
  const hasKey = data.embed.has_key && data.embed.kind === e.kind;
  const embProblem = embedProblem(e.kind, { baseUrl: e.baseUrl, model: e.model, apiKey }, hasKey, ai?.kind);
  const est = enrichEstimate(st.pending, cap || data.enrich.daily_cap);
  const choice = embedChoice(e.kind);

  const put = async (what: string, input: Parameters<ReturnType<typeof selfhost>['putEnrichment']>[0], done: string) => {
    setBusy(what);
    try {
      await selfhost().putEnrichment(input);
      await Promise.all([reload(), refresh()]);
      toast(done, 'success');
      return true;
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save.', 'error');
      return false;
    } finally {
      setBusy(null);
    }
  };
  const embedInput = (enabled?: boolean) => ({
    ...(enabled === undefined ? {} : { enabled }), kind: e.kind, model: e.model.trim(),
    ...(choice.needsUrl ? { base_url: e.baseUrl.trim() } : {}), ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
  });

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Toggle label="Enrich jobs with AI" checked={data.enrich.enabled} disabled={busy !== null || (!data.enrich.enabled && ai?.kind === 'none')}
            onChange={(v) => void put('enrich', { enrich: { enabled: v } }, v ? 'Enrichment on.' : 'Enrichment off.')} />
          <p className="text-sm text-muted-foreground">
            <span className="font-medium tabular-nums text-foreground">{fmtNum(st.pending)}</span> {st.pending === 1 ? 'job' : 'jobs'} not enriched yet
            {st.done_today > 0 && <> · <span className="tabular-nums">{fmtNum(st.done_today)}</span> today</>}
          </p>
        </div>
        <p className="max-w-prose text-sm text-muted-foreground">
          Reads each job with your AI provider{ai?.kind && ai.kind !== 'none' ? ` (${ai.kind === 'openai_compat' ? 'OpenAI-compatible' : ai.kind})` : ''} and fills in category, seniority, skills, years, cities and pay, so filters and match scores work on more than the title. Runs in the background in batches after each crawl.
          {ai?.kind === 'none' && ' Set up an AI provider first.'}
        </p>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Batch size" hint="Jobs per batch.">
            <Input type="number" min={1} max={100} inputMode="numeric" value={f.batch} onChange={(ev) => setForm({ ...f, batch: ev.target.value })} />
          </Field>
          <Field label="Daily limit" hint="Most jobs a day, so a big crawl cannot run up a paid key.">
            <Input type="number" min={1} max={100000} inputMode="numeric" value={f.cap} onChange={(ev) => setForm({ ...f, cap: ev.target.value })} />
          </Field>
          <Field label="Which jobs">
            <Select value={f.scope} onChange={(ev) => setForm({ ...f, scope: ev.target.value as EnrichScope })}>
              <option value="profile">Only jobs matching my target roles</option>
              <option value="all">All new jobs</option>
            </Select>
          </Field>
        </div>
        {st.needs_roles && f.scope === 'profile' && <p className="text-sm text-muted-foreground">Your profile has no target roles yet, so nothing matches. Add roles in your profile, or pick “All new jobs”.</p>}
        {st.pending > 0 && (
          <p className="flex max-w-prose items-start gap-2 text-sm text-muted-foreground">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              {fmtNum(st.pending)} jobs is about {approxTokens(est.tokensIn)} tokens in and {approxTokens(est.tokensOut)} out.
              That is free on a local model but can cost money on a paid key. At {fmtNum(cap || data.enrich.daily_cap)} a day it takes {est.days} {est.days === 1 ? 'day' : 'days'}; a local model takes several seconds a job.
            </span>
          </p>
        )}
        {st.problem && <p role="alert" className="text-sm text-destructive break-words">{st.problem}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={!!numbersProblem || busy !== null} loading={busy === 'numbers'}
            onClick={() => void put('numbers', { enrich: { batch_size: batch, daily_cap: cap, scope: f.scope } }, 'Enrichment settings saved.').then((ok) => ok && setForm(null))}>Save</Button>
          <Button disabled={!data.enrich.enabled && !data.embed.enabled || busy !== null} loading={busy === 'run'}
            onClick={async () => { setBusy('run'); try { await selfhost().runEnrichment(); await refresh(); toast('Started. Progress shows below.', 'success'); } catch (err) { toast(err instanceof Error ? err.message : 'Could not start.', 'error'); } finally { setBusy(null); } }}>
            <Sparkles aria-hidden />Enrich pending jobs now
          </Button>
          {numbersProblem && <span className="text-sm text-muted-foreground">{numbersProblem}</span>}
        </div>
        {st.progress && <EnrichProgressBlock progress={st.progress} now={now} pending={st.progress.phase === 'embedding' ? st.embed_pending : st.pending} />}
      </div>

      <div className="space-y-4 border-t border-border pt-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Toggle label="Embeddings for matching" checked={data.embed.enabled} disabled={busy !== null || (!data.embed.enabled && !!embProblem)}
            onChange={(v) => void put('embed', { embed: v ? embedInput(true) : { enabled: false } }, v ? 'Embeddings on.' : 'Embeddings off.').then((ok) => ok && setApiKey(''))} />
          {data.embed.enabled && st.embed_pending !== null && <p className="text-sm text-muted-foreground"><span className="font-medium tabular-nums text-foreground">{fmtNum(st.embed_pending)}</span> jobs without a vector</p>}
        </div>
        <p className="max-w-prose text-sm text-muted-foreground">
          Turns your profile and each job into {data.embed.dims} numbers, so For you ranks by meaning, not only by words. It needs an embeddings endpoint, which can differ from your AI provider. Switching the model replaces every stored vector.
        </p>
        <div role="radiogroup" aria-label="Embedding provider" className="grid gap-2 sm:grid-cols-2">
          {EMBED_CHOICES.map((c) => (
            <button key={c.kind} type="button" role="radio" aria-checked={c.kind === e.kind}
              onClick={() => { setEmb({ kind: c.kind, baseUrl: c.kind === data.embed.kind ? data.embed.base_url ?? c.baseUrl : c.baseUrl, model: c.kind === data.embed.kind ? data.embed.model || c.model : c.model }); setApiKey(''); setTest(null); }}
              className={cn('cursor-pointer rounded-xs border px-3.5 py-2.5 text-left transition-colors', c.kind === e.kind ? 'border-foreground bg-muted' : 'border-border-strong bg-card hover:bg-muted')}>
              <span className="block text-sm font-medium text-foreground">{c.label}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{c.hint}</span>
            </button>
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {choice.needsUrl && (
            <Field label="Server address" hint={e.kind === 'ollama' ? 'Ollama on this computer, as the api container sees it.' : 'The /v1 base URL.'} className="sm:col-span-2">
              <Input value={e.baseUrl} onChange={(ev) => setEmb({ ...e, baseUrl: ev.target.value })} placeholder="http://host.docker.internal:11434" spellCheck={false} autoComplete="off" inputMode="url" />
            </Field>
          )}
          <Field label="Embedding model" hint={e.kind === 'same' && ai?.kind === 'gemini' ? 'Leave blank for gemini-embedding-2.' : `Must give ${data.embed.dims} numbers per text.`}>
            <Input value={e.model} onChange={(ev) => setEmb({ ...e, model: ev.target.value })} placeholder={e.kind === 'same' && ai?.kind === 'gemini' ? 'gemini-embedding-2' : 'model name'} spellCheck={false} autoComplete="off" />
          </Field>
          {e.kind !== 'same' && (
            <Field label={choice.needsKey ? 'API key' : 'API key (optional)'} hint={hasKey ? 'A key is saved. Leave blank to keep it.' : 'Stored encrypted on your machine, never shown again.'}>
              <Input type="password" value={apiKey} onChange={(ev) => setApiKey(ev.target.value)} placeholder={hasKey ? '••••••••••••' : 'paste key'} autoComplete="off" spellCheck={false} />
            </Field>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={!!embProblem || busy !== null} loading={busy === 'embed-save'}
            onClick={() => void put('embed-save', { embed: embedInput() }, 'Embedding settings saved.').then((ok) => { if (ok) { setApiKey(''); setEmb(null); } })}>Save</Button>
          <Button disabled={!!embProblem || busy !== null} loading={busy === 'embed-test'}
            onClick={async () => {
              setTest(null);
              if (!(await put('embed-test', { embed: embedInput() }, 'Embedding settings saved.'))) return;
              setApiKey(''); setEmb(null); setBusy('embed-test');
              try { setTest(await selfhost().testEmbeddings()); } catch (err) { setTest({ ok: false, ms: 0, error: err instanceof Error ? err.message : 'The test failed.' }); } finally { setBusy(null); }
            }}>Test embeddings</Button>
          {embProblem && <span className="text-sm text-muted-foreground">{embProblem}</span>}
          <span role="status" aria-live="polite" className="min-w-0 text-sm">
            {test?.ok && <span className="inline-flex items-center gap-1 text-foreground"><Check className="size-4" aria-hidden />Works: {test.model}, {test.dims} dimensions, {test.ms} ms.</span>}
            {test && !test.ok && <span className="inline-flex items-start gap-1 text-destructive"><X className="mt-0.5 size-4 shrink-0" aria-hidden /><span className="break-words">{test.error || 'No answer.'}</span></span>}
          </span>
        </div>
      </div>
    </div>
  );
}
