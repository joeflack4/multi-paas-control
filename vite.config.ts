import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig(async () => {
  const mock = process.env.MOCK === '1' ? [(await import('./e2e/mock-plugin.ts')).mockApi()] : []
  return {
    root: 'src/web',
    plugins: [react(), ...mock],
    build: { outDir: '../../dist/web', emptyOutDir: true, sourcemap: false },
    server: { host: 'localhost', port: 4300, strictPort: true, proxy: mock.length ? undefined : { '/api': 'http://127.0.0.1:4301', '/intake': 'http://127.0.0.1:4301' } },
  }
})
