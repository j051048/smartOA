<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Download, RefreshCw, Server } from '@lucide/vue'
import { BUILD_REVISION_PATTERN, RELEASE_VERSION_PATTERN } from '../pwa/build-info'
import { request } from './api'
import { localTime } from './office'

type Build = { version?: string; revision?: string; mode?: string; environment?: string }
type Report = {
  expectedSchema: number; migration: string; state: string; checkedAt: number
  certificateUntil: number; backupAt: number; freeMiB: number; restoreAt: number; alerts: string[]
}
const alerts = new Map(Object.entries({
  service_down:'服务不可用', disk_low:'磁盘空间不足', disk_unavailable:'磁盘检测失败',
  certificate_expiring:'证书即将到期', certificate_invalid:'证书无效',
  backup_failed:'备份失败', backup_retention:'备份保留异常', backup_stale:'备份过期',
  backup_unavailable:'备份检测失败', replica_unavailable:'备份副本不可用',
}))
const busy = ref(false), now = ref(Date.now()), report = ref<Report>()
const web = ref<Build>(), api = ref<Build>()
const pending = '待核验'
async function webBuild(): Promise<Build | undefined> {
  const response = await fetch('/version.json', { cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(5000) })
  if (response.ok && !response.headers.get('content-type')?.includes('text/html')) return response.json()
}
async function refresh() {
  if (busy.value) return
  busy.value = true
  const [data, backend, frontend] = await Promise.all([
    request<Report>('admin/delivery').catch(() => undefined),
    request<Build>('status').catch(() => undefined),
    webBuild().catch(() => undefined),
  ])
  report.value = data
  api.value = backend
  web.value = frontend
  now.value = Date.now()
  busy.value = false
}
function build(info?: Build) {
  if (typeof info?.version !== 'string' || !RELEASE_VERSION_PATTERN.test(info.version)) return pending
  const tag = info.revision
  return info.version + (typeof tag === 'string' && BUILD_REVISION_PATTERN.test(tag) ? ' · ' + tag.slice(0,12) : '')
}
function time(value?:number) {
  return value && Number.isSafeInteger(value) && value > 0 && value <= 253402300799999 ? localTime(new Date(value).toISOString()) : pending
}
const state = computed(() => {
  const r = report.value
  if (!r) return '读取失败，请刷新'
  if (r.state === 'invalid') return '巡检数据异常'
  if (r.state === 'stale' || (r.state === 'live' && now.value - r.checkedAt >= 180000)) return '巡检数据已过期'
  return r.state === 'live' && time(r.checkedAt) !== pending ? '最近巡检' : '巡检待核验'
})
const warnings = computed(() => {
  const r = report.value
  const items = Array.isArray(r?.alerts) ? r.alerts.map(key => alerts.get(key) ?? '未知告警') : []
  if (r?.certificateUntil && r.certificateUntil <= now.value) items.push('证书已过期')
  if (r?.migration === 'mismatch') items.push('迁移记录不匹配')
  if (build(web.value) !== pending && build(api.value) !== pending &&
      (web.value?.version !== api.value?.version || (web.value?.revision && api.value?.revision && web.value.revision !== api.value.revision)))
    items.push('前后端版本不一致')
  return items.join(' · ')
})
const rows = computed(() => {
  const r = report.value, b = api.value
  const schema = r && Number.isSafeInteger(r.expectedSchema) ? ' · 目标 ' + r.expectedSchema + ' 项' : ''
  return {
    '运行环境': b?.environment === 'demo' ? '演示环境' : b?.mode === 'school' ? '学校模式' : b?.mode === 'local' ? '本地开发' : pending,
    '前端版本': build(web.value), '后端版本': build(b),
    '数据库迁移': (r?.migration === 'verified' ? '已核验' : r?.migration === 'mismatch' ? '不匹配' : pending) + schema,
    '证书有效期至': time(r?.certificateUntil), '最近备份': time(r?.backupAt),
    '磁盘可用空间': r && Number.isSafeInteger(r.freeMiB) && r.freeMiB >= 0 ? r.freeMiB.toLocaleString() + ' MiB' : pending,
    '最近恢复演练': time(r?.restoreAt),
  }
})
function save() {
  now.value = Date.now()
  const lines = [state.value + ' · ' + time(report.value?.checkedAt), warnings.value, ...Object.entries(rows.value).map(([k,v]) => k + '　' + v)]
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob(['\uFEFF', lines.join('\r\n')], {type:'text/plain;charset=utf-8'}))
  link.download = '交付概览-脱敏.txt'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
let timer:number
onMounted(() => {
  void refresh()
  timer = window.setInterval(() => { now.value = Date.now() }, 15000)
})
onUnmounted(() => window.clearInterval(timer))
</script>
<template>
  <section id="delivery-status" class="panel">
    <header>
      <h2><Server :size="19"/>交付概览</h2>
      <button class="text-link" :disabled="busy" @click="save"><Download :size="15"/>导出脱敏概览</button>
      <button class="text-link" :disabled="busy" aria-label="刷新交付概览" @click="refresh"><RefreshCw :size="15" :class="{spin:busy}"/>刷新</button>
    </header>
    <dl><div v-for="(value,key) in rows" :key="key"><dt>{{ key }}</dt><dd>{{ value }}</dd></div></dl>
    <small role="status" :class="{warn:state !== '最近巡检'}">{{ busy ? '正在读取…' : state }}<template v-if="report?.checkedAt"> · {{ time(report.checkedAt) }}</template></small>
    <small v-if="warnings" class="warn" role="alert">{{ warnings }}</small>
  </section>
</template>
<style scoped>
.panel{padding:24px;margin-bottom:18px}
header{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
h2{margin-right:auto}
dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,185px),1fr));gap:14px;background:#f4f8f8;padding:16px;border-radius:10px}
dt,small{color:var(--muted);font-size:13px}
dd{font-size:14px;font-weight:600;margin:5px 0 0;overflow-wrap:anywhere}
small{display:block;margin-top:6px}
.warn{color:#8a4312;font-weight:600}
@media(max-width:780px){.panel{padding:16px}dl{grid-template-columns:repeat(2,minmax(0,1fr));padding:12px}}
</style>
