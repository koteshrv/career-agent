import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Download, FolderOpen, LogOut, Settings as SettingsIcon } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { saas } from '../../lib/saas/client';
import { planById } from '../../lib/saas/plans';
import { Page, PageHeader, Section } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { Field, Input } from '../../components/ui/field';
import { useToast } from '../../components/ui/toast';
import { PlanBadge } from '../../components/billing/PlanBadge';
import { CreditMeter } from '../../components/billing/CreditMeter';
import { UserAvatar } from '../../components/account/UserAvatar';
import { formatDate } from '../../components/account/format';
import { NodeTokens } from '../../components/account/NodeTokens';
import { IS_SELFHOSTED } from '../../lib/mode';
import { tokenUsername } from '../../lib/selfhosted/client';

const METHOD_LABEL = { email: 'Email code', google: 'Google', github: 'GitHub' } as const;
const CONFIRM_WORD = 'DELETE';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-0.5 py-3 sm:grid-cols-[160px_1fr] sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm text-foreground min-w-0 break-words">{children}</dd>
    </div>
  );
}

export function Account() {
  const { session, signOut, setSession } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  if (!session) return null; // RequireAuth in App.tsx handles loading and signed-out
  if (IS_SELFHOSTED) return <LocalAccount onSignOut={async () => { navigate('/jobs'); await signOut(); }} />;
  const { user, subscription, usage } = session;
  const plan = planById(subscription.plan);
  const isPro = subscription.plan === 'pro';

  const closeConfirm = () => {
    if (deleting) return;
    setConfirmOpen(false);
    setTyped('');
    setError('');
  };

  const deleteAccount = async () => {
    setDeleting(true);
    setError('');
    try {
      await saas().deleteAccount();
      navigate('/jobs', { replace: true });
      setSession(null);
      toast('Your account was deleted. Your local data is still here.', 'success');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete the account. Try again.');
      setDeleting(false);
    }
  };

  return (
    <Page>
      <PageHeader
        title="Account"
        actions={
          <Button
            onClick={async () => {
              navigate('/jobs');
              await signOut();
            }}
          >
            <LogOut />
            Sign out
          </Button>
        }
      />

      <Section id="profile" title="Profile" panel>
        <div className="flex items-center gap-4">
          <UserAvatar user={user} className="size-14 text-base" />
          <div className="min-w-0">
            <p className="text-base font-semibold text-foreground truncate">{user.name || user.email}</p>
            {user.name && <p className="text-sm text-muted-foreground truncate">{user.email}</p>}
          </div>
        </div>
        <dl className="mt-4 divide-y divide-border border-t border-border">
          <Row label="Email">
            {user.email}
            {!user.emailVerified && <span className="ml-2 text-warning">Not verified</span>}
          </Row>
          {user.signInMethod && <Row label="Sign-in method">{METHOD_LABEL[user.signInMethod]}</Row>}
          <Row label="Member since">{formatDate(user.createdAt)}</Row>
        </dl>
      </Section>

      <Section id="plan" title="Plan" description={plan.tagline} panel actions={<PlanBadge plan={subscription.plan} />}>
        {isPro ? (
          <CreditMeter usage={usage} />
        ) : (
          <p className="text-sm text-muted-foreground max-w-prose">
            Free covers search, the pipeline, follow-ups and extension autofill. Pro adds AI match scores, drafts and tailored resumes.
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {!isPro && (
            <Button asChild variant="primary">
              <Link to="/pricing">Upgrade to Pro</Link>
            </Button>
          )}
          <Button asChild>
            <Link to="/account/billing">{isPro ? 'Manage billing' : 'Billing and invoices'}</Link>
          </Button>
        </div>
      </Section>

      {!IS_SELFHOSTED && <NodeTokens />}

      <Section id="danger" title="Delete account" description="Permanently delete your CareerAgent account.">
        <div className="rounded-md border border-destructive/40 p-5">
          <p className="text-sm text-foreground max-w-prose">
            This deletes your account, sign-in and billing record on our servers
            {isPro ? ' and ends your Pro subscription now, with no further charges' : ''}. Your profile, pipeline, drafts and resumes live
            in this browser and in the extension, so they stay until you clear them in Settings.
          </p>
          <Button variant="danger" className="mt-4" onClick={() => setConfirmOpen(true)}>
            Delete account
          </Button>
        </div>
      </Section>

      <Dialog
        open={confirmOpen}
        onClose={closeConfirm}
        dismissible={!deleting}
        title="Delete your account?"
        description="This cannot be undone."
        size="sm"
        footer={
          <>
            <Button onClick={closeConfirm} disabled={deleting}>
              Keep account
            </Button>
            <Button variant="danger" onClick={deleteAccount} disabled={typed.trim() !== CONFIRM_WORD || deleting}>
              {deleting ? 'Deleting' : 'Delete account'}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          <div>
            <p className="font-medium text-foreground">Deleted from our servers</p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">
              <li>Your account, email and sign-in</li>
              <li>{isPro ? 'Your Pro subscription, cancelled now with no further charges' : 'Your plan and AI credit history'}</li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-foreground">Kept on your devices</p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">
              <li>Profile, pipeline, drafts and resumes in this browser</li>
              <li>Everything stored in the extension</li>
            </ul>
          </div>
          <p className="text-muted-foreground">Invoices we are required to keep for tax purposes are retained.</p>
          <Field label={`Type ${CONFIRM_WORD} to confirm`} error={error || undefined}>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </Field>
          <p role="status" aria-live="polite" className="sr-only">{deleting ? 'Deleting your account' : ''}</p>
        </div>
      </Dialog>
    </Page>
  );
}

/** Self-hosted: one local login and a data folder on this machine. No plan, credits or billing exist here. */
function LocalAccount({ onSignOut }: { onSignOut: () => void }) {
  const username = tokenUsername();
  return (
    <Page>
      <PageHeader
        title="Account"
        description="This CareerAgent runs on your machine. There is no plan, no credits and no billing: AI calls go to the provider you set in Settings."
        actions={
          <Button onClick={onSignOut}>
            <LogOut />
            Sign out
          </Button>
        }
      />
      <Section id="instance" title="This instance" panel>
        <dl className="divide-y divide-border">
          <Row label="Signed in as">
            <span className="font-mono">{username || 'admin'}</span>
            <span className="block text-muted-foreground">Change the username and password in backend/core/config.json (Docker: backend-config.json), then restart.</span>
          </Row>
          <Row label="Data folder">
            <span className="font-mono">./data</span> next to docker-compose.yml (inside the container: <span className="font-mono">/app/data</span>), or{' '}
            <span className="font-mono">.data/</span> in the repo when run from source.
            <span className="block text-muted-foreground">It holds jobs.db, your resumes, the knowledge base vector store and the encryption key for saved API keys.</span>
          </Row>
        </dl>
      </Section>
      <Section id="local-data" title="Settings and backups" panel>
        <p className="text-sm text-muted-foreground max-w-prose">
          Back up by copying the data folder while CareerAgent is stopped. Export saves this browser&rsquo;s profile, pipeline and drafts as one JSON file.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button asChild variant="primary">
            <Link to="/settings">
              <SettingsIcon />
              Settings
            </Link>
          </Button>
          <Button asChild>
            <Link to="/settings#data">
              <Download />
              Export and import
            </Link>
          </Button>
          <Button asChild>
            <Link to="/settings/activity">
              <FolderOpen />
              Run history and logs
            </Link>
          </Button>
        </div>
      </Section>
    </Page>
  );
}
