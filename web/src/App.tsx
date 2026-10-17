import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { useEffect, type ReactNode } from 'react';
import { Header } from './components/Header';
import { BottomTabs } from './components/BottomTabs';
import { Home } from './pages/Home';
import { Pipeline } from './pages/Pipeline';
import { Drafts } from './pages/Drafts';
import { Settings } from './pages/Settings';
import { Profile } from './pages/Profile';
import { Portals } from './pages/Portals';
import { Logs } from './pages/Logs';
import { About } from './pages/About';
import { SecurityCheck } from './pages/SecurityCheck';
import { SecurityGuard } from './components/SecurityGuard';
import { ThemeProvider } from './components/ThemeProvider';
import { ResumeImportDialog } from './components/ResumeImportDialog';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ToastProvider } from './components/ui/toast';
import { hydrateFromExtension } from './lib/profileStorage';
import { SEOUpdater } from './components/SEOUpdater';
import { AuthProvider } from './context/AuthContext';
import { RequireAuth } from './components/auth/RequireAuth';
import { SignIn } from './pages/auth/SignIn';
import { AuthCallback } from './pages/auth/AuthCallback';
import { Pricing } from './pages/billing/Pricing';
import { Checkout } from './pages/billing/Checkout';
import { Account } from './pages/account/Account';
import { AccountBilling } from './pages/account/Billing';
import { LocalSignIn } from './pages/auth/LocalSignIn';
import { IS_SELFHOSTED } from './lib/mode';
import { Activity } from './pages/selfhosted/Activity';
import { OnboardingGate, Welcome } from './pages/selfhosted/Welcome';

// Selfhosted has no Turnstile security check; render children straight through.
const Guard = IS_SELFHOSTED
  ? ({ children }: { children: ReactNode }) => <>{children}</>
  : SecurityGuard;

function App() {
  // Pull the extension's copy of profile + tracker on load and whenever the tab regains focus.
  useEffect(() => {
    if (IS_SELFHOSTED) return; // the server is the only pipeline source
    hydrateFromExtension();
    const onVisible = () => {
      if (document.visibilityState === 'visible') hydrateFromExtension();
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
          {IS_SELFHOSTED && <OnboardingGate />}
          <Routes>
            {!IS_SELFHOSTED && <Route path="/security" element={<SecurityCheck />} />}
            <Route path="*" element={
              <Guard>
                <div className="h-[100dvh] flex flex-col bg-background text-foreground">
                  <Header />
                  <ResumeImportDialog />
                  <ErrorBoundary>
                    <div className="flex-1 min-h-0 flex flex-col">
                      <Routes>
                        <Route path="/" element={<Navigate to="/jobs" replace />} />
                        <Route path="/jobs" element={<Home mode="all" />} />
                        <Route path="/jobs/:id" element={<Home mode="all" />} />
                        <Route path="/matches" element={<Home mode="matches" />} />
                        <Route path="/matches/:id" element={<Home mode="matches" />} />
                        <Route path="/explore" element={<Navigate to="/jobs" replace />} />
                        <Route path="/dashboard" element={<Navigate to="/jobs" replace />} />
                        <Route path="/home" element={<Navigate to="/jobs" replace />} />
                        <Route path="/portals" element={<Portals />} />
                        <Route path="/about" element={<About />} />
                        <Route path="/drafts" element={<Drafts />} />
                        <Route path="/quick-generate" element={<Navigate to="/drafts" replace />} />

                        <Route path="/pipeline" element={<Pipeline tab="board" />} />
                        <Route path="/pipeline/followups" element={<Pipeline tab="followups" />} />
                        <Route path="/pipeline/stats" element={<Pipeline tab="stats" />} />
                        <Route path="/tracker" element={<Navigate to="/pipeline" replace />} />
                        <Route path="/applications" element={<Navigate to="/pipeline" replace />} />
                        <Route path="/followups" element={<Navigate to="/pipeline/followups" replace />} />
                        <Route path="/analytics" element={<Navigate to="/pipeline/stats" replace />} />

                        <Route path="/profile" element={<Profile />} />
                        <Route path="/settings" element={<Settings />} />
                        {IS_SELFHOSTED && <Route path="/welcome" element={<RequireAuth><Welcome /></RequireAuth>} />}
                        <Route path="/settings/activity" element={IS_SELFHOSTED ? <Activity /> : <Logs />} />
                        <Route path="/logs" element={<Navigate to="/settings/activity" replace />} />

                        <Route path="/signin" element={IS_SELFHOSTED ? <LocalSignIn /> : <SignIn />} />
                        <Route path="/account" element={<RequireAuth><Account /></RequireAuth>} />
                        {!IS_SELFHOSTED && <>
                          <Route path="/auth/callback" element={<AuthCallback />} />
                          <Route path="/pricing" element={<Pricing />} />
                          <Route path="/checkout" element={<RequireAuth><Checkout /></RequireAuth>} />
                          <Route path="/account/billing" element={<RequireAuth><AccountBilling /></RequireAuth>} />
                        </>}

                        <Route path="*" element={<Navigate to="/jobs" replace />} />
                      </Routes>
                    </div>
                  </ErrorBoundary>
                  <BottomTabs />
                </div>
              </Guard>
            } />
          </Routes>
        </Router>
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

export default App;
