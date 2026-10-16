import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { applyPalette, getPalette } from './lib/palette'
import { pruneCache } from './lib/pageCache'
import { setSaasClient } from './lib/saas/client'
import { setApplicationStore } from './lib/profileStorage'

applyPalette(getPalette())
pruneCache()

// Selfhosted builds swap the account API for the local FastAPI adapter; mock
// builds swap in the in-browser mock. The env checks are inline (not
// IS_SELFHOSTED/SAAS_MOCK) so the bundler sees constants and drops dead chunks.
const ready = import.meta.env.VITE_APP_MODE === 'selfhosted'
  ? Promise.all([
      import('./lib/selfhosted/saasAdapter').then((m) => setSaasClient(m.selfhostedSaasAdapter)),
      // The local jobs table is the pipeline, not this browser's localStorage.
      import('./lib/selfhosted/applicationStore').then((m) => setApplicationStore(m.serverApplicationStore)),
    ])
  : import.meta.env.VITE_SAAS_MOCK === '1'
    ? import('./lib/saas/mock').then((m) => setSaasClient(m.mockClient))
    : Promise.resolve()

void ready.then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
)
