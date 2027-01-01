<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ElButton, ElDrawer, ElMessage } from 'element-plus'
import { Download, FolderArchive, RefreshCw } from '@lucide/vue'
import { ApiError, errorText, receiveArchive, sessionGeneration } from './api'
import { archiveTasks, cancelArchive, exportText, rememberExports, type ArchiveTask } from './archive-exports'

const props = defineProps<{pulse:{open:boolean}}>()
const opened = ref(false)
const tasks = shallowRef<ArchiveTask[]>([])
const failure = ref('')
const active = ref('')
const waiting = ref(false)
const elapsed = ref(0)
const ready = computed(() => tasks.value.filter(row => row.state === 'ready' && row.remainingSeconds > elapsed.value).length)
const generation = sessionGeneration()
const controller = new AbortController()
const live = () => !controller.signal.aborted && generation === sessionGeneration()
let read: AbortController | undefined
let timer: number | undefined
let ticker: number | undefined
let receivedAt = Date.now()
function stop() {
  read?.abort()
  clearTimeout(timer)
  clearInterval(ticker)
  waiting.value = false
}
async function refresh() {
  stop()
  if (!live() || active.value || document.hidden) return
  read = new AbortController()
  const signal = read.signal
  waiting.value = true
  try {
    const rows = await archiveTasks(signal)
    if (!live() || signal.aborted) return
    const newCount = rows.filter(row => row.state === 'ready' &&
      !tasks.value.some(old => old.job === row.job && old.state === 'ready')).length
    const failed = rows.some(row => row.state === 'failed' &&
      !tasks.value.some(old => old.job === row.job && old.state === 'failed'))
    tasks.value = rows
    receivedAt = Date.now()
    elapsed.value = 0
    failure.value = ''
    rememberExports(!!rows.length)
    if (newCount) ElMessage.success('有 ' + newCount + ' 份档案已打包，请在导出任务中及时下载。')
    if (failed) ElMessage.warning('档案打包未完成，请查看导出任务。')
    if (rows.length) {
      const seconds = Math.min(...rows.map(row => row.remainingSeconds))
      const working = rows.some(row => ['queued','building','sending'].includes(row.state))
      timer = window.setTimeout(refresh, Math.max(1000, Math.min(seconds * 1000, working ? 2000 : 30000)))
      ticker = window.setInterval(() => { elapsed.value = Math.floor((Date.now() - receivedAt)/1000) }, 1000)
    }
  } catch (error) {
    if (!live() || signal.aborted) return
    tasks.value = []
    if (error instanceof ApiError && [401,403].includes(error.status)) {
      opened.value = false
      rememberExports(false)
      failure.value = ''
    } else {
      failure.value = errorText(error)
    }
  } finally { if (!signal.aborted) waiting.value = false }
}
async function act(row: ArchiveTask, download: boolean) {
  if (!live() || active.value || !tasks.value.includes(row)) return
  stop()
  active.value = row.job
  try {
    if (download) await receiveArchive(row.claimId, row.job, row.archiveNo, controller.signal)
    else await cancelArchive(row, controller.signal)
  } catch (error) {
    if (live()) ElMessage.error(errorText(error))
  } finally {
    active.value = ''
    if (live()) void refresh()
  }
}
function show() { opened.value = true; void refresh() }
watch(() => props.pulse, p => {
  if (p.open) show()
  else void refresh()
}, { immediate:true })
function visible() {
  if (document.hidden) stop()
  else if (opened.value || tasks.value.length || failure.value || rememberExports()) void refresh()
}
onMounted(() => document.addEventListener('visibilitychange',visible))
onBeforeUnmount(() => { stop(); controller.abort(); document.removeEventListener('visibilitychange',visible) })
</script>

<template>
  <button v-if="tasks.length || failure" id="archive-jobs" aria-label="档案导出任务" title="档案导出任务" class="help jobs" @click="show">
    <FolderArchive :size="18" /><span>导出</span><b>{{ failure ? '!' : ready || tasks.length }}</b>
  </button>
  <ElDrawer v-model="opened" append-to-body size="min(440px, 100vw)" title="档案导出任务" destroy-on-close>
    <section id="archive-job-list">
      <div class="intro"><b>当前登录会话</b>
        <button class="action-link" :disabled="waiting || !!active" @click="refresh">
          <RefreshCw :size="14" />刷新
        </button>
      </div>
      <p>每人最多保留 3 份，后台单份上限 128 MB。打包完成后 5 分钟内可下载一次。内容以打包时为准。</p>
      <p v-if="failure" role="alert">{{ failure }}</p>
      <p v-else-if="!tasks.length" role="status">{{ waiting ? '正在读取任务…' : '暂无导出任务。请在归档详情校验后选择后台打包。' }}</p>
      <article v-for="task in tasks" :key="task.job" :data-archive-task="task.state">
        <b>{{ task.archiveNo }}</b>
        <p :class="{failed:task.state==='failed'}">{{ exportText(task, elapsed) }}</p>
        <ElButton v-if="task.state==='ready'" class="receive" type="primary" :disabled="!!active || elapsed >= task.remainingSeconds"
          :loading="active===task.job" @click="act(task,true)"><Download :size="15"/>下载 ZIP</ElButton>
        <ElButton v-if="task.state!=='sending'" :disabled="!!active" @click="act(task,false)">
          {{ ['queued','building'].includes(task.state) ? '取消任务' : '移除' }}
        </ElButton>
      </article>
      <p v-if="tasks.length">退出后原任务将无法领取。服务重启或下载中断后，请重新打包。</p>
    </section>
  </ElDrawer>
</template>

<style scoped>
.jobs b {font-size:12px;color:#fff;background:#006d60;border-radius:9px;padding:2px 5px}
.intro {display:flex;justify-content:space-between;align-items:center}
article {border-block-start:1px solid var(--line,#e3ebe8);padding:18px 0;overflow-wrap:anywhere}
p {line-height:1.65;color:#526b66;font-size:13px;margin:8px 0 14px}
[role="alert"], .failed {color:#a43024}
</style>
