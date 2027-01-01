import { defineConfig, loadEnv } from 'vite'
import type { Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import packageInfo from './package.json'
import { buildInfo } from './pwa/build-info'
import { createServiceWorker, PWA_PUBLIC_ASSETS, PWA_STATIC_REVISION } from './pwa/service-worker'

const backend = {
  target: 'http://127.0.0.1:8080',
  changeOrigin: true,
  timeout: 10_000,
}
const proxy = {
  '/api/v1/admin/models/probe': { ...backend, timeout: 15_000 },
  '/api/v1/admin/staff-import/confirm': { ...backend, timeout: 120_000 },
  '/api': backend,
}

// FNV-1a，仅用于根据构建产物计算可复现的缓存版本，不作为安全摘要。
function fnv1a(hash: number, value: string): number {
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function pwaServiceWorker(revision: string | undefined): Plugin {
  return {
    name: 'campus-pwa-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const info = buildInfo(packageInfo.version, revision)
      const files = Object.values(bundle)
        .filter((item) => !item.fileName.endsWith('.map') && item.fileName !== 'sw.js')
        .map((item) => ({
          name: item.fileName,
          content: item.type === 'chunk' ? item.code : (typeof item.source === 'string' ? item.source : Array.from(item.source).join(',')),
        }))
        .sort((left, right) => left.name.localeCompare(right.name))
      let hash = fnv1a(2166136261, PWA_STATIC_REVISION)
      hash = fnv1a(hash, JSON.stringify(info))
      for (const file of files) {
        hash = fnv1a(hash, file.name)
        hash = fnv1a(hash, file.content)
      }
      const version = `${PWA_STATIC_REVISION}-${hash.toString(36)}`
      // Only follow static imports from the entry. Dynamic business chunks
      // join this version's cache on first use, never during installation.
      const shell = new Set(['/index.html', ...PWA_PUBLIC_ASSETS])
      function include(name: string) {
        if (shell.has('/' + name)) return
        shell.add('/' + name)
        const item = bundle[name]
        if (item?.type !== 'chunk') return
        item.imports.forEach(include)
        item.viteMetadata?.importedCss.forEach(include)
      }
      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk' && item.isEntry) include(item.fileName)
      }
      const precache = [...shell]
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: createServiceWorker({ version, precache }),
      })
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: `${JSON.stringify(info)}\n`,
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'CAMPUS_')
  return {
  plugins: [vue(), pwaServiceWorker(env.CAMPUS_BUILD_REVISION)],
  // Keep the entry and lazy chunks on the same drive when the desktop is a Windows junction.
  resolve: { preserveSymlinks: true },
  optimizeDeps: { include: ['qrcode-generator'] },
  server: {
    host: '127.0.0.1', port: 5173, strictPort: true, proxy,
    // Windows can exclusively lock editor staging files until the atomic replace.
    watch: { ignored: ['**/*.tmpdir', '**/*.tmpdir/**', '**/*.tmp'] },
  },
  preview: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
  }
})
