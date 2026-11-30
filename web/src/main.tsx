import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './lib/install' // listens for beforeinstallprompt before any page mounts
import { initErrorTracking, track } from './lib/track'
import { captureRef } from './lib/referral'
import { recordFirstTouch, visitSource } from './lib/attribution'
import App from './App.tsx'
import { applyPalette, getPalette } from './lib/palette'
import { pruneCache } from './lib/pageCache'
import { setSaasClient } from './lib/saas/client'

// A tab (or a crawler's cached render) holding an old index.html asks for a chunk the new deploy no longer has: reload to pick up the
// new build, at most once a minute so a chunk that is really gone cannot loop. Storage blocked: no reload.
window.addEventListener('vite:preloadError', (e) => {
  try {
    const last = Number(sessionStorage.getItem('preload-reloaded-at') || 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem('preload-reloaded-at', String(Date.now()));
  } catch {
    return
  }
  e.preventDefault()
  window.location.reload()
})

initErrorTracking()
recordFirstTouch() // before anything creates the visitor id
// One visit event per browser tab session, so visitors who only look around still count.
try { if (!sessionStorage.getItem('ca_visit')) { sessionStorage.setItem('ca_visit', '1'); track('visit', visitSource()); } } catch { /* storage blocked */ }
applyPalette(getPalette())
captureRef() // ?ref=<invite code> on any page, before the router reads the URL
pruneCache()

// The mock account API loads only in VITE_SAAS_MOCK=1 builds. The env check is
// inline (not SAAS_MOCK) so the bundler sees a constant and drops the mock chunk.
const ready = import.meta.env.VITE_SAAS_MOCK === '1'
  ? Promise.all([import('./lib/saas/mock'), import('./lib/saas/mockSelfhost'), import('./lib/selfhost')]).then(([m, h, sh]) => { setSaasClient(m.mockClient); sh.setSelfhostClient(h.mockSelfhost) })
  : Promise.resolve()

// Web push (public/sw.js) for the hosted app, in production and dev; a self-hosted build has no push and skips it.
if (import.meta.env.VITE_APP_MODE !== 'selfhosted' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => {}))
}

void ready.then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
)
