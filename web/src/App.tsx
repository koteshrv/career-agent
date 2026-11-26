import { BETA_FREE } from './lib/beta';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Header } from './components/Header';
import { AnnouncementBanner } from './components/AnnouncementBanner';
import { BottomTabs } from './components/BottomTabs';
import { BotCheck, Verify } from './components/BotCheck';
import { WorkspaceFooter } from './components/SiteFooter';
import { InstallHint } from './components/InstallHint';
import { ExtensionNudge } from './components/ExtensionNudge';
import { ThemeProvider } from './components/ThemeProvider';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ToastProvider } from './components/ui/toast';
import { hydrateFromExtension, refreshAccount } from './lib/profileStorage';
import { SEOUpdater } from './components/SEOUpdater';
import { AuthProvider, useAuth, wasSignedIn } from './context/AuthContext';
import { RequireAuth } from './components/auth/RequireAuth';
import { RequireAccount } from './components/auth/RequireAccount';
import { SignIn } from './pages/auth/SignIn';
import { AuthCallback } from './pages/auth/AuthCallback';
import { PageSkeleton } from './components/ui/skeleton';
import { NotFound } from './pages/NotFound';

// Pages load on demand.
const Landing = lazy(() => import('./pages/Landing').then((m) => ({ default: m.Landing })));
const CompanyPage = lazy(() => import('./pages/Stats').then((m) => ({ default: m.CompanyPage })));
const SkillPage = lazy(() => import('./pages/Stats').then((m) => ({ default: m.SkillPage })));
const SkillsIndex = lazy(() => import('./pages/Stats').then((m) => ({ default: m.SkillsIndex })));
const InsightPage = lazy(() => import('./pages/Stats').then((m) => ({ default: m.InsightPage })));
const InsightsIndex = lazy(() => import('./pages/Stats').then((m) => ({ default: m.InsightsIndex })));
const ResumeImportDialog = lazy(() => import('./components/ResumeImportDialog').then((m) => ({ default: m.ResumeImportDialog })));
const Home = lazy(() => import('./pages/Home').then((m) => ({ default: m.Home })));
const Compare = lazy(() => import('./pages/Compare').then((m) => ({ default: m.Compare })));
const SkillCity = lazy(() => import('./pages/SkillCity').then((m) => ({ default: m.SkillCity })));
const Pipeline = lazy(() => import('./pages/Pipeline').then((m) => ({ default: m.Pipeline })));
const Following = lazy(() => import('./pages/Following').then((m) => ({ default: m.Following })));
const Documents = lazy(() => import('./pages/Documents').then((m) => ({ default: m.Documents })));
const Drafts = lazy(() => import('./pages/Drafts').then((m) => ({ default: m.Drafts })));
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })));
const Profile = lazy(() => import('./pages/Profile').then((m) => ({ default: m.Profile })));
const Portals = lazy(() => import('./pages/Portals').then((m) => ({ default: m.Portals })));
const Logs = lazy(() => import('./pages/Logs').then((m) => ({ default: m.Logs })));
const Analytics = lazy(() => import('./pages/data/Analytics').then((m) => ({ default: m.Analytics })));
const Status = lazy(() => import('./pages/data/Status').then((m) => ({ default: m.Status })));
const About = lazy(() => import('./pages/About').then((m) => ({ default: m.About })));
const Methodology = lazy(() => import('./pages/Methodology').then((m) => ({ default: m.Methodology })));
const Privacy = lazy(() => import('./pages/Legal').then((m) => ({ default: m.Privacy })));
const Terms = lazy(() => import('./pages/Legal').then((m) => ({ default: m.Terms })));
const Contact = lazy(() => import('./pages/Legal').then((m) => ({ default: m.Contact })));
const Refund = lazy(() => import('./pages/Legal').then((m) => ({ default: m.Refund })));
const Shipping = lazy(() => import('./pages/Legal').then((m) => ({ default: m.Shipping })));
const HelpIndex = lazy(() => import('./pages/Content').then((m) => ({ default: m.HelpIndex })));
const HelpArticle = lazy(() => import('./pages/Content').then((m) => ({ default: m.HelpArticle })));
const BlogIndex = lazy(() => import('./pages/Content').then((m) => ({ default: m.BlogIndex })));
const BlogPost = lazy(() => import('./pages/Content').then((m) => ({ default: m.BlogPost })));
const ExtensionConnect = lazy(() => import('./pages/ExtensionConnect').then((m) => ({ default: m.ExtensionConnect })));
const Extension = lazy(() => import('./pages/Extension').then((m) => ({ default: m.Extension })));
const Report = lazy(() => import('./pages/Report').then((m) => ({ default: m.Report })));
const Referral = lazy(() => import('./pages/Referral').then((m) => ({ default: m.Referral })));
const Share = lazy(() => import('./pages/Share').then((m) => ({ default: m.Share })));
/** /matches/:id was For you's copy of /jobs/:id. */
/** Signed in: straight to Jobs, without first showing the landing placeholder while its code loads. */
function Root() {
  const { session, loading } = useAuth();
  if (session) return <Navigate to="/jobs" replace />;
  if (loading && wasSignedIn()) return null;
  return <Suspense fallback={<LandingFallback />}><Landing /></Suspense>;
}

const Pricing = lazy(() => import('./pages/billing/Pricing').then((m) => ({ default: m.Pricing })));
const Checkout = lazy(() => import('./pages/billing/Checkout').then((m) => ({ default: m.Checkout })));
const Account = lazy(() => import('./pages/account/Account').then((m) => ({ default: m.Account })));
const AccountBilling = lazy(() => import('./pages/account/Billing').then((m) => ({ default: m.AccountBilling })));

// Help and blog describe the hosted service (plans, credits, billing), so a self-hosted build leaves them out.
const HOSTED = import.meta.env.VITE_APP_MODE !== 'selfhosted';

function LandingFallback() {
  return (
    <div className="relative flex-1 min-h-0 overflow-y-auto">
      <div className="flex min-h-full flex-col">
        <div className="mx-auto flex w-full max-w-[1760px] flex-1 flex-col px-4 sm:px-6 xl:px-10">
          <div className="w-full flex-1 pt-3 sm:pt-4 pb-12">
            <div>
              <div className="relative mx-auto max-w-[760px] text-center">
                <h1 className="text-[32px] font-semibold leading-[1.08] tracking-[-0.02em] text-foreground sm:text-[48px]">
                  Every job, straight from the company.
                </h1>
                <p className="mx-auto mt-4 max-w-[56ch] text-lg leading-relaxed text-muted-foreground">
                  Open jobs taken from companies' own career sites, worldwide, remote roles included. Scored against your resume, with the skills you bring and the ones the job still wants.
                </p>
                <div className="mx-auto mt-16 flex h-16 max-w-[640px] items-center gap-2 rounded-lg border border-border-strong bg-card p-2 shadow-sm" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function App() {
  // The resume-import dialog's chunk loads only when something asks to open it.
  const [importMounted, setImportMounted] = useState(false);
  useEffect(() => {
    const on = () => setImportMounted(true);
    window.addEventListener('open_onboarding_modal', on);
    return () => window.removeEventListener('open_onboarding_modal', on);
  }, []);
  // When the tab regains focus: what another device changed in the account, then what the extension saved meanwhile.
  // (Sign-in loads the account, in AuthProvider.)
  useEffect(() => {
    let lastRun = 0;
    const onVisible = () => {
      // At most once a minute: tab switching must not hammer the API.
      if (document.visibilityState !== 'visible' || Date.now() - lastRun < 60_000) return;
      lastRun = Date.now();
      void refreshAccount().then(hydrateFromExtension);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  return (
    <ThemeProvider defaultTheme="system" storageKey="careeragent-theme">
      <ToastProvider>
        <AuthProvider>
        <Router>
          <SEOUpdater />
          <Routes>
            <Route path="/security" element={<Navigate to="/jobs" replace />} />
            <Route path="*" element={
              <>
                <div className="h-[100dvh] flex flex-col bg-background pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] text-foreground">
                  <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:rounded-xs focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground">Skip to content</a>
                  <AnnouncementBanner />
                  <Header />
                  {importMounted && (
                    <Suspense fallback={null}>
                      <ResumeImportDialog startOpen />
                    </Suspense>
                  )}
                  <ErrorBoundary>
                    <main id="main" tabIndex={-1} className="flex-1 min-h-0 flex flex-col focus:outline-none">
                      <Suspense fallback={<PageSkeleton />}>
                      <Routes>
                        <Route path="/" element={<Root />} />
                        <Route path="/jobs" element={<Home mode="all" />} />
                        <Route path="/jobs/:id" element={<Home mode="all" />} />
                        <Route path="/jobs/:skill/:city" element={<SkillCity />} />
                        <Route path="/compare/:slug" element={<Compare />} />
                        <Route path="/companies" element={<Portals />} />
                        <Route path="/companies/:slug" element={<CompanyPage />} />
                        <Route path="/skills" element={<SkillsIndex />} />
                        <Route path="/skills/:skill" element={<SkillPage />} />
                        <Route path="/insights" element={<InsightsIndex />} />
                        <Route path="/insights/:category" element={<InsightPage />} />
                        <Route path="/matches" element={<RequireAccount what="matches"><Home mode="matches" /></RequireAccount>} />
                        <Route path="/matches/:id" element={<RequireAccount what="matches"><Home mode="matches" /></RequireAccount>} />
                        <Route path="/explore" element={<Navigate to="/jobs" replace />} />
                        <Route path="/dashboard" element={<Navigate to="/jobs" replace />} />
                        <Route path="/home" element={<Navigate to="/jobs" replace />} />
                        <Route path="/portals" element={<Navigate to="/companies" replace />} />
                        <Route path="/about" element={<About />} />
                        <Route path="/methodology" element={<Methodology />} />
                        <Route path="/privacy" element={<Privacy />} />
                        <Route path="/terms" element={<Terms />} />
                        <Route path="/contact" element={<Contact />} />
                        <Route path="/refund" element={<Refund />} />
                        <Route path="/shipping" element={<Shipping />} />
                        {HOSTED && <Route path="/help" element={<HelpIndex />} />}
                        {HOSTED && <Route path="/help/:slug" element={<HelpArticle />} />}
                        {HOSTED && <Route path="/blog" element={<BlogIndex />} />}
                        {HOSTED && <Route path="/blog/:slug" element={<BlogPost />} />}
                        <Route path="/resumes" element={<Navigate to="/documents#resumes" replace />} />
                        <Route path="/documents" element={<RequireAccount what="documents"><Documents /></RequireAccount>} />
                        <Route path="/following" element={<RequireAccount what="followed companies"><Following /></RequireAccount>} />
                        <Route path="/drafts" element={<RequireAccount what="drafts"><Drafts /></RequireAccount>} />
                        <Route path="/quick-generate" element={<Navigate to="/drafts" replace />} />

                        <Route path="/pipeline" element={<RequireAccount what="pipeline"><Pipeline tab="board" /></RequireAccount>} />
                        <Route path="/pipeline/followups" element={<RequireAccount what="pipeline"><Pipeline tab="followups" /></RequireAccount>} />
                        <Route path="/pipeline/stats" element={<RequireAccount what="pipeline"><Pipeline tab="stats" /></RequireAccount>} />
                        <Route path="/tracker" element={<Navigate to="/pipeline" replace />} />
                        <Route path="/applications" element={<Navigate to="/pipeline" replace />} />
                        <Route path="/followups" element={<Navigate to="/pipeline/followups" replace />} />
                        <Route path="/analytics" element={<Analytics />} />
                        <Route path="/status" element={<Status />} />

                        <Route path="/profile" element={<RequireAccount what="profile"><Profile /></RequireAccount>} />
                        <Route path="/settings" element={<Settings />} />
                        <Route path="/settings/activity" element={<Logs />} />
                        <Route path="/logs" element={<Navigate to="/settings/activity" replace />} />

                        <Route path="/signin" element={<SignIn />} />
                        <Route path="/verify" element={<Verify />} />
                        <Route path="/auth/callback" element={<AuthCallback />} />
                        <Route path="/extension/connect" element={<ExtensionConnect />} />
                        {HOSTED && <Route path="/extension" element={<Extension />} />}
                        {HOSTED && <Route path="/report" element={<Report />} />}
                        <Route path="/share" element={<Share />} />
                        <Route path="/r/:code" element={<Referral />} />
                        <Route path="/invite/:code" element={<Referral />} />
                        <Route path="/pricing" element={BETA_FREE ? <Navigate to="/" replace /> : <Pricing />} />
                        <Route path="/checkout" element={BETA_FREE ? <Navigate to="/" replace /> : <RequireAuth><Checkout /></RequireAuth>} />
                        <Route path="/account" element={<RequireAuth><Account /></RequireAuth>} />
                        <Route path="/account/billing" element={<RequireAuth>{BETA_FREE ? <Navigate to="/account" replace /> : <AccountBilling />}</RequireAuth>} />

                        <Route path="/signup" element={<Navigate to="/signin" replace />} />
                        <Route path="*" element={<NotFound />} />
                      </Routes>
                      </Suspense>
                    </main>
                  </ErrorBoundary>
                  {HOSTED && <InstallHint />}
                  {HOSTED && <ExtensionNudge />}
                  <WorkspaceFooter />
                  <BottomTabs />
                  <BotCheck />
                </div>
              </>
            } />
          </Routes>
        </Router>
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

export default App;
