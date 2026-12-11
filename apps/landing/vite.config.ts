import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'

export default defineConfig(({ isSsrBuild }) => ({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  // two pages: the landing (index.html) and the docs template (docs.html, filled by scripts/prerender.mjs)
  build: isSsrBuild ? {} : { rollupOptions: { input: { main: path.resolve(import.meta.dirname, 'index.html'), docs: path.resolve(import.meta.dirname, 'docs.html') } } },
  server: { host: '127.0.0.1', port: 5190 },
}))
