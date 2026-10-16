import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Selfhosted dev proxies /api to the local FastAPI backend; saas dev proxies
// to the hosted API. VITE_APP_MODE is a shell env var (see package.json docs).
const selfhosted = process.env.VITE_APP_MODE === 'selfhosted'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
  ],
  server: {
    proxy: selfhosted
      ? {
          '/api': {
            target: 'http://localhost:8000',
            changeOrigin: true,
          },
        }
      : {
          '/v1': {
            target: 'https://api.careeragent.fyi',
            changeOrigin: true,
          },
          '/api': {
            target: 'https://api.careeragent.fyi',
            changeOrigin: true,
          },
        },
  },
})
