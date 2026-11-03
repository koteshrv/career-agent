import { BETA_FREE } from '../../lib/beta';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { LogOut } from 'lucide-react';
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
import { AccountDocuments, AccountResumes } from '../../components/account/AccountFiles';
import { AiUsageMeter } from '../../components/billing/AiUsageMeter';
import { InviteCard } from '../../components/account/InviteCard';
import { InvitePassCard } from '../../components/account/InvitePassCard';
import { useDocuments, useReferrals, useResumes } from '../../lib/saas/hooks';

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
  const resumes = useResumes();
  const documents = useDocuments();
  const keepsFiles = Boolean(resumes.data || documents.data);
  const referrals = useReferrals();

  if (!session) return null; // RequireAuth in App.tsx handles loading and signed-out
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
      toast('Your account and everything in it were deleted.', 'success');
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

      {!BETA_FREE && <Section id="plan" title="Plan" description={BETA_FREE ? 'Free beta: every feature is free while we test.' : plan.tagline} panel actions={<PlanBadge plan={subscription.plan} />}>
        {/* Every plan has a monthly pool (Free and Basic too); an account without one (an older API) gets the plan summary. */}
        {usage.features || (usage.credits?.limit ?? usage.creditsIncluded) > 0 || (usage.credits?.bonus ?? 0) > 0 ? (
          <CreditMeter usage={usage} />
        ) : (
          <p className="text-sm text-muted-foreground max-w-prose">
            Search, the pipeline, follow-ups and extension autofill are free.{!BETA_FREE && ' Pro adds AI match scores, drafts and resume import.'}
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

      {!BETA_FREE && referrals.data && (
        <Section
          id="invite"
          title="Invite friends, get credits"
          description={`When a friend creates an account through your link, you both get ${referrals.data.credits_per_referral ?? 20} AI credits. They last 60 days, on top of your monthly credits.`}
          panel
        >
          <InviteCard />
        </Section>
      )}
      <InvitePassCard />

      <AccountResumes />

      <AccountDocuments />

      <Section id="danger" title="Delete account" description="Permanently delete your CareerAgent account.">
        <div className="rounded-md border border-destructive/40 p-5">
          <p className="text-sm text-foreground max-w-prose">
            This deletes your account and everything kept in it on our servers: your profile, pipeline, match scores, drafts,
            saved answers{keepsFiles ? ', resumes and documents' : ''}
            {isPro && !BETA_FREE ? ', and ends your Pro subscription now, with no further charges' : ''}.
            {BETA_FREE ? ' Your account and everything in it is deleted.' : ' Invoices are kept, detached from your account, as tax law requires. Download your data first from Settings if you want a copy.'} The extension keeps its own copy on your computer until you clear it there.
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
              <li>Your profile, pipeline, match scores, drafts and saved answers</li>
              <li>{BETA_FREE ? 'Your AI usage history' : isPro ? 'Your Pro subscription, cancelled now with no further charges' : 'Your plan and AI usage history'}</li>
              {keepsFiles && <li>Resumes and documents kept in your account</li>}
            </ul>
          </div>
          <div>
            <p className="font-medium text-foreground">Kept on your computer</p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">
              <li>What the extension stores, until you clear it there</li>
            </ul>
          </div>
          {!BETA_FREE && <p className="text-muted-foreground">Invoices we are required to keep for tax purposes are retained.</p>}
          <Field label={`Type ${CONFIRM_WORD} to confirm`} error={error || undefined}>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </Field>
          <p role="status" aria-live="polite" className="sr-only">{deleting ? 'Deleting your account' : ''}</p>
        </div>
      </Dialog>
    </Page>
  );
}
