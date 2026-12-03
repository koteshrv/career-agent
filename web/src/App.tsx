import { BETA_FREE } from './lib/beta';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { Header } from './components/Header';
import { AnnouncementBanner } from './components/AnnouncementBanner';
import { BottomTabs } from './components/BottomTabs';
import { WorkspaceFooter } from './components/SiteFooter';
import { InstallHint } from './components/InstallHint';
import { ExtensionNudge } from './components/ExtensionNudge';
import { ThemeProvider } from './components/ThemeProvider';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ToastProvider } from './components/ui/toast';
import { ConfirmHost } from './components/ui/confirm';
import { hydrateFromExtension, refreshAccount } from './lib/profileStorage';
import { SEOUpdater } from './components/SEOUpdater';
import { AuthProvider, useAuth, wasSignedIn } from './context/AuthContext';
import { RequireAuth } from './components/auth/RequireAuth';
import { BotCheck, Verify } from './components/BotCheck';
import { SignIn } from './pages/auth/SignIn';
import { AuthCallback } from './pages/auth/AuthCallback';
import { SELFHOST, HOSTED } from './lib/mode';
import { SelfhostRoot, Unlock } from './pages/selfhost/Entry';
import { RequireAccount } from './components/auth/RequireAccount';
import { PageSkeleton } from './components/ui/skeleton';
import { NotFound } from './pages/NotFound';

// Pages load on demand. Pages that exist only on the hosted site are `HOSTED ? lazy(...) : Gone`: the flag is a build-time constant, so a self-hosted build drops their chunks.
const Gone: ComponentType = () => null;
const Setup: ComponentType = SELFHOST ? lazy(() => import('./pages/Setup').then((m) => ({ default: m.Setup }))) : Gone;
const Landing: ComponentType = HOSTED ? lazy(() => import('./pages/Landing').then((m) => ({ default: m.Landing }))) : Gone;
const CompanyPage = lazy(() => import('./pages/Stats').then((m) => ({ default: m.CompanyPage })));
const SkillPage = lazy(() => import('./pages/Stats').then((m) => ({ default: m.SkillPage })));
const SkillsIndex = lazy(() => import('./pages/Stats').then((m) => ({ default: m.SkillsIndex })));
const InsightPage = lazy(() => import('./pages/Stats').then((m) => ({ default: m.InsightPage })));
const InsightsIndex = lazy(() => import('./pages/Stats').then((m) => ({ default: m.InsightsIndex })));
const ResumeImportDialog = lazy(() => import('./components/ResumeImportDialog').then((m) => ({ default: m.ResumeImportDialog })));
const Home = lazy(() => import('./pages/Home').then((m) => ({ default: m.Home })));
const Compare: ComponentType = HOSTED ? lazy(() => import('./pages/Compare').then((m) => ({ default: m.Compare }))) : Gone;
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
const Status: ComponentType = HOSTED ? lazy(() => import('./pages/data/Status').then((m) => ({ default: m.Status }))) : Gone;
const About: ComponentType = HOSTED ? lazy(() => import('./pages/About').then((m) => ({ default: m.About }))) : Gone;
const Methodology: ComponentType = HOSTED ? lazy(() => import('./pages/Methodology').then((m) => ({ default: m.Methodology }))) : Gone;
const Privacy: ComponentType = HOSTED ? lazy(() => import('./pages/Legal').then((m) => ({ default: m.Privacy }))) : Gone;
const Terms: ComponentType = HOSTED ? lazy(() => import('./pages/Legal').then((m) => ({ default: m.Terms }))) : Gone;
const Contact: ComponentType = HOSTED ? lazy(() => import('./pages/Legal').then((m) => ({ default: m.Contact }))) : Gone;
const Refund: ComponentType = HOSTED ? lazy(() => import('./pages/Legal').then((m) => ({ default: m.Refund }))) : Gone;
const Shipping: ComponentType = HOSTED ? lazy(() => import('./pages/Legal').then((m) => ({ default: m.Shipping }))) : Gone;
const DocsIndex: ComponentType = HOSTED ? lazy(() => import('./pages/Docs').then((m) => ({ default: m.DocsIndex }))) : Gone;
const DocsPage: ComponentType = HOSTED ? lazy(() => import('./pages/Docs').then((m) => ({ default: m.DocsPage }))) : Gone;
const HelpIndex: ComponentType = HOSTED ? lazy(() => import('./pages/Content').then((m) => ({ default: m.HelpIndex }))) : Gone;
const HelpArticle: ComponentType = HOSTED ? lazy(() => import('./pages/Content').then((m) => ({ default: m.HelpArticle }))) : Gone;
const BlogIndex: ComponentType = HOSTED ? lazy(() => import('./pages/Content').then((m) => ({ default: m.BlogIndex }))) : Gone;
const BlogPost: ComponentType = HOSTED ? lazy(() => import('./pages/Content').then((m) => ({ default: m.BlogPost }))) : Gone;
const ExtensionConnect: ComponentType = HOSTED ? lazy(() => import('./pages/ExtensionConnect').then((m) => ({ default: m.ExtensionConnect }))) : Gone;
const Extension: ComponentType = HOSTED ? lazy(() => import('./pages/Extension').then((m) => ({ default: m.Extension }))) : Gone;
const Report: ComponentType = HOSTED ? lazy(() => import('./pages/Report').then((m) => ({ default: m.Report }))) : Gone;
const Referral: ComponentType = HOSTED ? lazy(() => import('./pages/Referral').then((m) => ({ default: m.Referral }))) : Gone;
const Share = lazy(() => import('./pages/Share').then((m) => ({ default: m.Share })));
/** /matches/:id was For you's copy of /jobs/:id. */
/** Signed in: straight to Jobs, without first showing the landing placeholder while its code loads. */
function HostedRoot() {
  const { session, loading } = useAuth();
  if (session) return <Navigate to="/jobs" replace />;
  if (loading && wasSignedIn()) return null;
  return <Suspense fallback={<LandingFallback />}><Landing /></Suspense>;
}
const Root = SELFHOST ? SelfhostRoot : HostedRoot;

const Pricing: ComponentType = HOSTED ? lazy(() => import('./pages/billing/Pricing').then((m) => ({ default: m.Pricing }))) : Gone;
const Checkout: ComponentType = HOSTED ? lazy(() => import('./pages/billing/Checkout').then((m) => ({ default: m.Checkout }))) : Gone;
const Account: ComponentType = HOSTED ? lazy(() => import('./pages/account/Account').then((m) => ({ default: m.Account }))) : Gone;
const AccountBilling: ComponentType = HOSTED ? lazy(() => import('./pages/account/Billing').then((m) => ({ default: m.AccountBilling }))) : Gone;

/** Hosted-only paths. A self-hosted build has no sign-in, pricing, account, help, blog or legal pages: they go to Jobs. */
const HOSTED_ONLY_PATHS = ['/signin', '/signup', '/verify', '/auth/callback', '/pricing', '/checkout', '/account', '/account/billing', '/r/:code', '/invite/:code', '/extension/connect', '/extension', '/report', '/help', '/help/:slug', '/docs', '/docs/:slug', '/blog', '/blog/:slug', '/compare/:slug', '/about', '/methodology', '/privacy', '/terms', '/contact', '/refund', '/shipping', '/status'];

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

/** Self-hosted with a SELFHOST_PASSWORD: nothing loads until it is entered. */
function Gate({ children }: { children: ReactNode }) {
  const { locked } = useAuth();
  return SELFHOST && locked ? <Unlock /> : <>{children}</>;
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
        <ConfirmHost />
        <AuthProvider>
        <Gate>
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

                        <Route path="/profile" element={<RequireAccount what="profile"><Profile /></RequireAccount>} />
                        <Route path="/settings" element={<Settings />} />
                        <Route path="/settings/activity" element={<Logs />} />
                        <Route path="/logs" element={<Navigate to="/settings/activity" replace />} />

                        <Route path="/share" element={<Share />} />

                        {HOSTED && (
                          <>
                          <Route path="/compare/:slug" element={<Compare />} />
                          <Route path="/about" element={<About />} />
                          <Route path="/methodology" element={<Methodology />} />
                          <Route path="/privacy" element={<Privacy />} />
                          <Route path="/terms" element={<Terms />} />
                          <Route path="/contact" element={<Contact />} />
                          <Route path="/refund" element={<Refund />} />
                          <Route path="/shipping" element={<Shipping />} />
                          <Route path="/help" element={<HelpIndex />} />
                          <Route path="/help/:slug" element={<HelpArticle />} />
                          <Route path="/docs" element={<DocsIndex />} />
                          <Route path="/docs/:slug" element={<DocsPage />} />
                          <Route path="/blog" element={<BlogIndex />} />
                          <Route path="/blog/:slug" element={<BlogPost />} />
                          <Route path="/status" element={<Status />} />
                          <Route path="/signin" element={<SignIn />} />
                          <Route path="/verify" element={<Verify />} />
                          <Route path="/auth/callback" element={<AuthCallback />} />
                          <Route path="/extension/connect" element={<ExtensionConnect />} />
                          <Route path="/extension" element={<Extension />} />
                          <Route path="/report" element={<Report />} />
                          <Route path="/r/:code" element={<Referral />} />
                          <Route path="/invite/:code" element={<Referral />} />
                          <Route path="/pricing" element={BETA_FREE ? <Navigate to="/" replace /> : <Pricing />} />
                          <Route path="/checkout" element={BETA_FREE ? <Navigate to="/" replace /> : <RequireAuth><Checkout /></RequireAuth>} />
                          <Route path="/account" element={<RequireAuth><Account /></RequireAuth>} />
                          <Route path="/account/billing" element={<RequireAuth>{BETA_FREE ? <Navigate to="/account" replace /> : <AccountBilling />}</RequireAuth>} />
                          <Route path="/signup" element={<Navigate to="/signin" replace />} />
                          </>
                        )}
                        {SELFHOST && <Route path="/setup" element={<Setup />} />}
                        {SELFHOST && HOSTED_ONLY_PATHS.map((path) => <Route key={path} path={path} element={<Navigate to="/jobs" replace />} />)}
                        <Route path="*" element={<NotFound />} />
                      </Routes>
                      </Suspense>
                    </main>
                  </ErrorBoundary>
                  {HOSTED && <InstallHint />}
                  {HOSTED && <ExtensionNudge />}
                  <WorkspaceFooter />
                  <BottomTabs />
                  {HOSTED && <BotCheck />}
                </div>
              </>
            } />
          </Routes>
        </Router>
        </Gate>
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

export default App;
