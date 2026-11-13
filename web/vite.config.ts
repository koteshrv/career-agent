import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { loadEnv, type ProxyOptions } from 'vite'

// Dev only: the production API accepts requests from https://careeragent.fyi (CSRF origin check), so the proxy presents that origin and
// sign-in works on http://localhost like on the site. Job search needs a browser that passed Turnstile, which localhost cannot; set
// VITE_DEV_JWT in .env.local (a bearer issued by the API) to give the proxy one for search.
// VITE_API_TARGET points the proxy at another API (a local one for testing admin writes); the default is production.
const devProxy = (jwt: string, target = 'https://api.careeragent.fyi'): ProxyOptions => ({
  target,
  changeOrigin: true,
  configure: (proxy) => {
    proxy.on('proxyReq', (req) => {
      req.setHeader('origin', target.startsWith('https://api.careeragent.fyi') ? 'https://careeragent.fyi' : 'http://localhost:5173');
      if (jwt && !req.getHeader('authorization')) req.setHeader('authorization', `Bearer ${jwt}`);
    });
  },
})

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const jwt = env.VITE_DEV_JWT ?? ''
  const target = process.env.VITE_API_TARGET || env.VITE_API_TARGET || undefined
  return {
  plugins: [
    react(),
    tailwindcss(),
    // Optional head tags from build env, production builds only; unset means nothing is rendered.
    // VITE_CF_ANALYTICS_TOKEN: Cloudflare Web Analytics beacon (cookie-free). VITE_GSC_TOKEN: Google Search Console meta verification.
    {
      name: 'optional-head-tags',
      apply: 'build',
      transformIndexHtml: () => {
        const tags: { tag: string; attrs: Record<string, string | boolean>; injectTo: 'head' }[] = []
        const cf = env.VITE_CF_ANALYTICS_TOKEN?.trim()
        if (cf) tags.push({ tag: 'script', attrs: { defer: true, src: 'https://static.cloudflareinsights.com/beacon.min.js', 'data-cf-beacon': JSON.stringify({ token: cf }) }, injectTo: 'head' })
        const gsc = env.VITE_GSC_TOKEN?.trim()
        if (gsc) tags.push({ tag: 'meta', attrs: { name: 'google-site-verification', content: gsc }, injectTo: 'head' })
        return tags
      },
    },
  ],
  build: {
    // Vite 8 splits every icon into its own file (~90 chunks, ~80 requests to open Jobs). Icons go in one chunk.
    rolldownOptions: { output: { advancedChunks: { groups: [
      { name: 'icons', test: /node_modules[\\/]lucide-react/ },
    ] } } },
  },
  server: {
    proxy: { '/v1': devProxy(jwt, target), '/api': devProxy(jwt, target) },
  },
  }
})
