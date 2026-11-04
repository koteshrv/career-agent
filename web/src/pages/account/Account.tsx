import { BETA_FREE } from '../../lib/beta';
import { Link, useNavigate } from 'react-router-dom';
import { LogOut } from 'lucide-react';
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

export function Account() {
  const { session, signOut } = useAuth();
  const navigate = useNavigate();
  if (!session) return null; // RequireAuth in App.tsx handles loading and signed-out
  const { user, subscription, usage } = session;
  const plan = planById(subscription.plan);
  const isPro = subscription.plan !== 'free';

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
    </Page>
  );
}
