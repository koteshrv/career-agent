import { BETA_FREE } from '../../lib/beta';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Download, LogOut } from 'lucide-react';
import { saas } from '../../lib/saas/client';
import { Dialog } from '../../components/ui/dialog';
import { Field, Input } from '../../components/ui/field';
import { useToast } from '../../components/ui/toast';
import { useAuth } from '../../context/AuthContext';
import { planById } from '../../lib/saas/plans';
import { Page, PageHeader, Section } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { PlanBadge } from '../../components/billing/PlanBadge';
import { CreditMeter } from '../../components/billing/CreditMeter';
import { UserAvatar } from '../../components/account/UserAvatar';
import { formatDate } from '../../components/account/format';
import { AiUsageMeter } from '../../components/billing/AiUsageMeter';
import { InvitePassCard } from '../../components/account/InvitePassCard';

const METHOD_LABEL = { email: 'Email code', google: 'Google', github: 'GitHub' } as const;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-0.5 py-3 sm:grid-cols-[160px_1fr] sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm text-foreground min-w-0 break-words">{children}</dd>
    </div>
  );
}

/** This app's own localStorage keys (not the colour palette, which is a device preference). */
function clearAppStorage() {
  try {
    for (const k of Object.keys(localStorage)) if (/^(careeragent|ca_)/.test(k) && k !== 'careeragent-palette') localStorage.removeItem(k);
  } catch { /* storage blocked */ }
}

export function Account() {
  const { session, signOut } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [exporting, setExporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [typed, setTyped] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  if (!session) return null; // RequireAuth in App.tsx handles loading and signed-out
  const { user, subscription, usage } = session;
  const plan = planById(subscription.plan);
  const isPro = subscription.plan !== 'free';

  const download = async () => {
    setExporting(true);
    try {
      const blob = await saas().exportAccount();
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `careeragent-data-${new Date().toISOString().slice(0, 10)}.json` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch {
      toast('Could not prepare your data. Try again in a moment.', 'error');
    } finally {
      setExporting(false);
    }
  };

  const deleteAccount = async () => {
    setDeleting(true);
    setDeleteError('');
    try {
      await saas().deleteAccount(typed.trim());
    } catch (e) {
      setDeleteError(e instanceof Error && e.message ? e.message : 'Could not delete the account. Try again.');
      setDeleting(false);
      return;
    }
    await signOut();
    clearAppStorage();
    window.location.assign('/'); // a full load drops everything still in memory
  };

  return (
    <Page>
      <PageHeader
        title="Account"
        actions={
          <Button
            onClick={async () => {
              await signOut();
              navigate('/jobs');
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

      {!BETA_FREE && <Section id="plan" title="Plan" description={BETA_FREE ? 'Free beta: every feature is free while we test.' : plan.tagline} panel actions={<PlanBadge plan={subscription.plan} />}>
        {/* Every plan has a monthly pool (Free too); an account without one (an older API) gets the plan summary. */}
        {usage.features || (usage.credits?.limit ?? usage.creditsIncluded) > 0 || (usage.credits?.bonus ?? 0) > 0 ? (
          <CreditMeter usage={usage} />
        ) : (
          <p className="text-sm text-muted-foreground max-w-prose">
            Search, the pipeline, follow-ups and extension autofill are free.{!BETA_FREE && ' Pro adds AI match scores, drafts, tailored resumes and resume import.'}
          </p>
        )}
        <AiUsageMeter className="mt-5 border-t border-border pt-5" />
        <div className="mt-4 flex flex-wrap gap-2">
          {!isPro && !BETA_FREE && (
            <Button asChild variant="primary">
              <Link to="/pricing">Upgrade to Pro</Link>
            </Button>
          )}
          {!BETA_FREE && (
            <Button asChild>
              <Link to="/account/billing">{isPro ? 'Manage billing' : 'Billing and invoices'}</Link>
            </Button>
          )}
        </div>
      </Section>}

      <InvitePassCard />

      <Section id="data" title="Your data" description="Download everything we keep for your account, or delete the account and all of it." panel>
        <div className="flex flex-wrap gap-2">
          <Button onClick={download} loading={exporting}>
            <Download />
            Download my data
          </Button>
          <Button variant="danger" onClick={() => { setTyped(''); setDeleteError(''); setConfirmDelete(true); }}>
            Delete account
          </Button>
        </div>
      </Section>

      <Dialog
        open={confirmDelete}
        onClose={() => !deleting && setConfirmDelete(false)}
        dismissible={!deleting}
        size="sm"
        title="Delete your account?"
        description="This removes your profile, pipeline, drafts, scores and saved documents, and cancels any subscription. It cannot be undone. Invoices are kept, as tax law requires."
        footer={
          <>
            <Button onClick={() => setConfirmDelete(false)} disabled={deleting}>Keep my account</Button>
            <Button variant="danger" onClick={deleteAccount} loading={deleting} disabled={typed.trim().toLowerCase() !== user.email.toLowerCase()}>
              Delete account
            </Button>
          </>
        }
      >
        <Field label={`Type ${user.email} to confirm`} error={deleteError}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
        </Field>
      </Dialog>
    </Page>
  );
}
