import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// Separate entry and output. No school PWA, environment file or proxy.
export default defineConfig({
  root: 'company',
  envDir: false,
  publicDir: false,
  resolve: { preserveSymlinks: true },
  plugins: [vue()],
  build: { assetsInlineLimit: 0 },
})
