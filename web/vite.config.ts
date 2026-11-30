import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { loadEnv, type Plugin, type ProxyOptions } from 'vite'
import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// VITE_APP_MODE=selfhosted: the build that runs on someone's own machine (Dockerfile.selfhost). Nothing of the hosted site leaks into it:
// no third-party origins in the head, no crawler files, no service worker, no Pages headers.
const SELFHOST_DROP = ['sw.js', '_headers', '_redirects', 'llms.txt', 'robots.txt', 'sitemap-static.xml', 'social-preview-v3.png', '404.html', '.well-known']
const selfhostBuild = (): Plugin => ({
  name: 'selfhost-build',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler: (html) => html
      .replace(/<link rel="(?:preconnect|dns-prefetch)"[^>]*>\s*/g, '')
      .replace(/<meta (?:property="og:|name="twitter:)[^>]*>\s*/g, '')
      .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>\s*/g, '')
      .replace(/<noscript>[\s\S]*?<\/noscript>/g, '<noscript>CareerAgent needs JavaScript.</noscript>')
      .replace(/<meta name="robots" content="[^"]*"/, '<meta name="robots" content="noindex, nofollow"')
      .replace(/<title>[^<]*<\/title>/, '<title>CareerAgent</title>')
      .replace(/<meta name="description" content="[^"]*"/, '<meta name="description" content="Your self-hosted CareerAgent"'),
  },
  closeBundle() {
    const dist = join(process.cwd(), 'dist')
    for (const f of SELFHOST_DROP) rmSync(join(dist, f), { recursive: true, force: true })
    // Hosted-only pages are folded out of the router by the build constant, but their chunks are still written. Drop every chunk nothing references any more.
    const dir = join(dist, 'assets')
    const files = readdirSync(dir).filter((f) => f.endsWith('.js'))
    const text = new Map(files.map((f) => [f, readFileSync(join(dir, f), 'utf8')]))
    const seen = new Set<string>()
    const visit = (src: string) => { for (const f of files) if (!seen.has(f) && src.includes(f)) { seen.add(f); visit(text.get(f)!) } }
    visit(readFileSync(join(dist, 'index.html'), 'utf8'))
    for (const f of files) if (!seen.has(f)) rmSync(join(dir, f))
  },
})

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
    ...(env.VITE_APP_MODE === 'selfhosted' ? [selfhostBuild()] : []),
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
  resolve: { alias: env.VITE_APP_MODE === 'selfhosted' ? [{ find: '@marsidev/react-turnstile', replacement: fileURLToPath(new URL('./src/lib/turnstileStub.ts', import.meta.url)) }] : [] },
  build: {
    // Vite 8 splits every icon into its own file (~90 chunks, ~80 requests to open Jobs). Icons go in one chunk.
    // Self-hosted: the owner's contact details (config/legal) are only reached from hosted-only code, so let the bundler drop them with it.
    rolldownOptions: { ...(env.VITE_APP_MODE === 'selfhosted' ? { treeshake: { moduleSideEffects: [{ test: /src[\\/]config[\\/]legal/, sideEffects: false }] } } : {}), output: { advancedChunks: { groups: [
      { name: 'icons', test: /node_modules[\\/]lucide-react/ },
    ] } } },
  },
  server: {
    // The docs pages are the markdown in the repo's docs/ (src/lib/content.ts), one level above this app.
    fs: { allow: ['.', '../docs'] },
    proxy: { '/v1': devProxy(jwt, target), '/api': devProxy(jwt, target) },
  },
  }
})
