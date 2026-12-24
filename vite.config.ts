import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'src/web',
  plugins: [react()],
  build: { outDir: '../../dist/web', emptyOutDir: true, sourcemap: false },
  server: { host: 'localhost', port: 4300, strictPort: true, proxy: { '/api': 'http://127.0.0.1:4301' } },
})
