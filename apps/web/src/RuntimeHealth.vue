<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { Activity, RefreshCw } from '@lucide/vue'
import { errorText, request } from './api'
import { localTime } from './office'

import { actions, diagnostic, queues, ratio, type Report } from './runtime-diagnostics'

function download(report: Report) {
  const file = new Blob([JSON.stringify(diagnostic(report), null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = 'campus-diagnostic-' + new Date(report.checkedAt).toISOString().slice(0, 10) + '.json'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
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
        {{ data.status === 'ok' ? '依赖与队列正常' : data.alerts.length + ' 项告警' }}
      </strong>
      <button v-if="data" type="button" id="runtime-diagnostic" class="text-link" :disabled="busy" @click="download(data)">导出脱敏诊断</button>
      <button class="text-link" aria-label="刷新运行监测" :disabled="busy" @click="refresh"><RefreshCw :size="15" :class="{spin:busy}"/>刷新</button>
    </header>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <template v-if="data">
      <div class="checks">
        <span :class="{warn: !data.database}">数据库 {{ data.database ? '正常' : '查询失败' }}</span>
        <span :class="{warn: !data.risk}">风控服务 {{ data.risk ? '正常' : '不可用，请人工核对' }}</span>
        <span :class="{warn: !data.ocr}">OCR 环境 {{ data.ocr ? '就绪' : '请检查依赖和模型' }}</span>
      </div>
      <p class="hint" v-for="hint in actions(data)" :key="hint">{{ hint }}</p>
      <div v-if="data.performance" class="readings">
        <div>近 5 分钟请求<strong>{{ data.performance.requests }}</strong></div>
        <div>平均响应<strong>{{ data.performance.meanMs == null ? '暂无样本' : data.performance.meanMs + ' ms' }}</strong></div>
        <div>服务错误率（5xx）<strong>{{ ratio(data.performance.serverErrors,data.performance.requests) }}</strong></div>
        <div>CPU / 内存<strong>{{ [data.performance.cpuPercent,data.performance.memoryPercent].map(v => v == null ? '未检测' : v + '%').join(' / ') }}</strong></div>
      </div>
      <details v-if="data.forms || data.experience" id="runtime-experience">
        <summary>报账体验统计 · 仅本校可见</summary>
        <div class="readings">
          <template v-if="data.experience">
            <div>提交到归档平均用时<strong>{{ data.experience.meanSeconds == null ? '暂无样本' : (data.experience.meanSeconds < 60 ? data.experience.meanSeconds + ' 秒' : (data.experience.meanSeconds / 60).toFixed(1) + ' 分钟') + ' · ' + data.experience.archived + ' 笔' }}</strong></div>
            <div>已决单据退回率<strong>{{ ratio(data.experience.returned, data.experience.decided) }}</strong></div>
            <div>票据预审修正率<strong>{{ ratio(data.experience.corrected, data.experience.vouchers) }}</strong></div>
          </template>
          <div v-if="data.forms">提交校验失败率<strong>{{ ratio(data.forms.invalid, data.forms.attempts) }}</strong></div>
        </div>
        <small v-if="!data.experience">暂时无法读取归档、退回和修正统计。</small>
        <small>取最近 500 个报账版本中的已归档及已决记录，重提另计。最近 500 次成功预审中的发票和签收单，改过字段才计修正。</small>
        <small>本实例近一小时实际提交的校验失败次数 ÷ 成功与校验失败次数之和。未送达服务器、仅前端阻止、版本冲突和系统错误均不计。重启后重新计数。</small>
      </details>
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
.panel{padding:24px;margin-bottom:18px}
header,.checks{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header h2{margin-right:auto}
strong,span{color:var(--teal);background:#e6f6f1;padding:6px 12px;border-radius:16px;font-size:13px}
.checks{margin:16px 0}
small{display:block;color:var(--muted);margin-top:12px}
.warn{background:#fff2de;color:#8a4312;font-weight:600}
summary{cursor:pointer;color:var(--teal);font-size:14px}
.tasks{overflow:auto}
.hint{font-size:13px;line-height:1.6;color:#8a4312}
.readings{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(155px,100%),1fr));gap:12px;margin:14px 0}
.readings>div{font-size:13px;color:var(--muted)}
.readings strong{display:block;background:none;font-size:15px;padding:5px 0}
details+details{margin-top:16px}
table{width:100%;border-collapse:collapse;margin-top:10px;white-space:nowrap}
th,td{padding:8px;text-align:right;border-bottom:1px solid var(--line);font-size:13px}
th:first-child{text-align:left}
@media(max-width:780px){.panel{padding:16px}}
</style>
