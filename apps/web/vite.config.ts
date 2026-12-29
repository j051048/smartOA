import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

const backend = {
  target: 'http://127.0.0.1:8080',
  changeOrigin: true,
  timeout: 10_000,
}
const proxy = {
  '/api/v1/admin/staff-import/confirm': { ...backend, timeout: 120_000 },
  '/api': backend,
}

export default defineConfig({
  plugins: [vue()],
  // Keep the entry and lazy chunks on the same drive when the desktop is a Windows junction.
  resolve: { preserveSymlinks: true },
  optimizeDeps: { include: ['qrcode-generator'] },
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
  preview: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
})
