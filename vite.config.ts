import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

declare const process: { env: Record<string, string | undefined> }
const API = process.env.ENERGENIUS_API ?? 'http://127.0.0.1:8000'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    open: false,
    proxy: { '/api': { target: API, changeOrigin: false, timeout: 300000, proxyTimeout: 300000 } },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    proxy: { '/api': { target: API, changeOrigin: false, timeout: 300000, proxyTimeout: 300000 } },
  },
  build: {
    chunkSizeWarningLimit: 2000,
  },
})
