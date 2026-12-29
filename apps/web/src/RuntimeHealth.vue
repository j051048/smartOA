<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { Activity, RefreshCw } from '@lucide/vue'
import { errorText, request } from './api'
import { localTime } from './office'

const queues = { preview: '上传预审', finance: '票据核验', contract: '合同风控', joint: '材料联审' }
type Queue = { code: keyof typeof queues; queued: number; running: number; failed: number; oldestSeconds: number }
type Report = {
  checkedAt: string; status: 'ok' | 'degraded'; database: boolean; risk: boolean
  ocr: boolean; alerts: string[]; queues: Queue[]
}
const data = ref<Report>(), busy = ref(false), error = ref('')
async function refresh() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    data.value = await request<Report>('admin/runtime-health')
  } catch (e) {
    data.value = undefined
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
let interval: number | undefined
function checkVisible() {
  if (!document.hidden) void refresh()
}
onMounted(() => {
  void refresh()
  interval = window.setInterval(checkVisible, 60_000)
  document.addEventListener('visibilitychange', checkVisible)
})
onUnmounted(() => {
  window.clearInterval(interval)
  document.removeEventListener('visibilitychange', checkVisible)
})
</script>
<template>
  <section id="runtime-health" class="panel">
    <header>
      <h2><Activity :size="19"/>运行监测</h2>
      <strong v-if="data" :class="{warn: data.status === 'degraded'}" role="status">
        {{ data.status === 'ok' ? '检查通过' : data.alerts.length + ' 项告警' }}
      </strong>
      <button class="text-link" aria-label="刷新运行监测" :disabled="busy" @click="refresh"><RefreshCw :size="15" :class="{spin:busy}"/>刷新</button>
    </header>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <template v-if="data">
      <div class="checks">
        <span :class="{warn: !data.database}">数据库 {{ data.database ? '正常' : '查询失败' }}</span>
        <span :class="{warn: !data.risk}">风控服务 {{ data.risk ? '正常' : '不可用，请人工核对' }}</span>
        <span :class="{warn: !data.ocr}">OCR 环境 {{ data.ocr ? '就绪' : '请检查依赖和模型' }}</span>
      </div>
      <details v-if="data.queues.length" :open="data.alerts.some(code => code.includes('_'))">
        <summary>查看后台任务</summary>
        <div class="tasks">
          <table>
            <thead><tr><th>任务</th><th>排队</th><th>处理中</th><th>最长停留</th><th>近 1 小时失败</th></tr></thead>
            <tbody><tr v-for="q in data.queues" :key="q.code">
              <th>{{ queues[q.code] }}</th><td>{{ q.queued }}</td><td>{{ q.running }}</td>
              <td :class="{warn: data.alerts.includes(q.code+'_slow')}">{{ q.oldestSeconds }} 秒</td>
              <td :class="{warn: data.alerts.includes(q.code+'_failures')}">{{ q.failed }}</td>
            </tr></tbody>
          </table>
        </div>
      </details>
      <small>最近检查 {{ localTime(data.checkedAt) }} · 约每分钟检查一次</small>
    </template>
  </section>
</template>
<style scoped>
.panel{max-width:940px;padding:24px;margin-bottom:18px}
header,.checks{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header h2{margin-right:auto}
strong,span{color:var(--teal);background:#e6f6f1;padding:6px 12px;border-radius:16px;font-size:13px}
.checks{margin:16px 0}
small{display:block;color:var(--muted);margin-top:12px}
.warn{background:#fff2de;color:#8a4312;font-weight:600}
summary{cursor:pointer;color:var(--teal);font-size:14px}
.tasks{overflow:auto}
table{width:100%;border-collapse:collapse;margin-top:10px;white-space:nowrap}
th,td{padding:8px;text-align:right;border-bottom:1px solid var(--line);font-size:13px}
th:first-child{text-align:left}
@media(max-width:780px){.panel{padding:16px}}
</style>
