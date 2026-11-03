import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// The admin app (admin.html -> dist-admin/), served by ops-api at /admin/ on the dashboard host.
// Dev: `vite --config vite.admin.config.ts` proxies /v1 (the ops-api admin proxy) to VITE_API_TARGET, default a local ops-api on :4010.
export default defineConfig({
  base: '/admin/',
  publicDir: false, // none of the public site's files (sw.js, manifest, sitemaps) belong here
  build: { outDir: 'dist-admin', rollupOptions: { input: 'admin.html' } },
  plugins: [react(), tailwindcss()],
  server: { proxy: { '/v1': { target: process.env.VITE_API_TARGET || 'http://localhost:4010', changeOrigin: true } } },
})
