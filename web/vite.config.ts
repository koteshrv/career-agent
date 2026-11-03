import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { loadEnv, type ProxyOptions } from 'vite'

// Dev only: the production API accepts requests from https://careeragent.fyi (CSRF origin check), so the proxy presents that origin and
// sign-in works on http://localhost like on the site. Job search needs a browser that passed Turnstile, which localhost cannot; set
// VITE_DEV_JWT in .env.local (a bearer issued by the API) to give the proxy one for search.
const devProxy = (jwt: string): ProxyOptions => ({
  target: 'https://api.careeragent.fyi',
  changeOrigin: true,
  configure: (proxy) => {
    proxy.on('proxyReq', (req) => {
      req.setHeader('origin', 'https://careeragent.fyi');
      if (jwt && !req.getHeader('authorization')) req.setHeader('authorization', `Bearer ${jwt}`);
    });
  },
})

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const jwt = loadEnv(mode, process.cwd(), 'VITE_').VITE_DEV_JWT ?? ''
  return {
  plugins: [
    react(),
    tailwindcss(),
  ],
  server: {
    proxy: { '/v1': devProxy(jwt), '/api': devProxy(jwt) },
  },
  }
})
