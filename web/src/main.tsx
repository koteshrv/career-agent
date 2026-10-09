import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { applyPalette, getPalette } from './lib/palette'
import { pruneCache } from './lib/pageCache'
import { setSaasClient } from './lib/saas/client'

applyPalette(getPalette())
pruneCache()

// The mock account API loads only in VITE_SAAS_MOCK=1 builds. The env check is
// inline (not SAAS_MOCK) so the bundler sees a constant and drops the mock chunk.
const ready = import.meta.env.VITE_SAAS_MOCK === '1'
  ? import('./lib/saas/mock').then((m) => setSaasClient(m.mockClient))
  : Promise.resolve()

void ready.then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
)
