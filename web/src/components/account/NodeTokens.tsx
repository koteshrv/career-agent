import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, Trash2 } from 'lucide-react';
import { saas, type NodeToken } from '../../lib/saas/client';
import { Section } from '../ui/page';
import { Button } from '../ui/button';
import { IconButton } from '../ui/icon-button';
import { Field, Input } from '../ui/field';
import { useToast } from '../ui/toast';
import { formatDate } from './format';

const say = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Tokens a self-hosted CareerAgent uses to reach this account's hosted index (its "Hosted index token" setting).
 * The secret is shown once, right after it is made; the server only keeps a hash.
 */
export function NodeTokens() {
  const toast = useToast();
  const [tokens, setTokens] = useState<NodeToken[] | null>(null);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = () => saas().listNodeTokens().then((r) => setTokens(r.tokens ?? [])).catch((e) => { setTokens([]); toast(say(e), 'error'); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, []);

  const create = async () => {
    setBusy(true);
    try {
      const { token } = await saas().createNodeToken({ label: label.trim() || undefined });
      setFresh(token);
      setCopied(false);
      setLabel('');
      await load();
    } catch (e) {
      toast(say(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (t: NodeToken) => {
    try {
      await saas().revokeNodeToken(t.id);
      setTokens((list) => (list ?? []).filter((x) => x.id !== t.id));
      toast(`Revoked ${t.label || 'token'}`, 'success');
    } catch (e) {
      toast(say(e), 'error');
    }
  };

  const copy = async () => {
    if (!fresh) return;
    try {
      await navigator.clipboard.writeText(fresh);
      setCopied(true);
    } catch {
      toast('Could not copy. Select the token and copy it by hand.', 'error');
    }
  };

  return (
    <Section id="self-host" title="Self-host connection" description="Let a self-hosted CareerAgent read the hosted job index with your account. Paste the token into its Settings, under Alerts and schedule." panel>
      <div className="space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field label="Label" hint="Optional. Which machine this is for." className="flex-1">
            <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Home server" maxLength={60} />
          </Field>
          <Button variant="primary" onClick={create} disabled={busy}>
            <KeyRound />
            {busy ? 'Creating' : 'Create token'}
          </Button>
        </div>

        {fresh && (
          <div role="status" className="rounded-md border border-warning/30 bg-warning-soft p-3.5 text-sm">
            <p className="font-medium text-foreground">Copy this token now. It is not shown again.</p>
            <div className="mt-2 flex items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded-xs border border-border bg-card px-2.5 py-1.5 font-mono text-xs text-foreground">{fresh}</code>
              <IconButton label={copied ? 'Copied' : 'Copy token'} onClick={copy}>
                {copied ? <Check className="text-success" /> : <Copy />}
              </IconButton>
            </div>
          </div>
        )}

        {tokens === null ? (
          <p className="text-sm text-muted-foreground">Loading tokens</p>
        ) : tokens.length === 0 ? (
          <p className="text-sm text-muted-foreground">No tokens yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border bg-card">
            {tokens.map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{t.label || 'Unlabelled token'}</p>
                  <p className="text-xs text-muted-foreground">
                    Created {formatDate(t.created_at)} · {t.last_used_at ? `last used ${formatDate(t.last_used_at)}` : 'never used'}
                  </p>
                </div>
                <IconButton label={`Revoke ${t.label || 'token'}`} size="sm" tone="danger" onClick={() => revoke(t)}>
                  <Trash2 />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}
