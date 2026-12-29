import { onShow } from '@dcloudio/uni-app'
import { computed, ref } from 'vue'
import { getStatus } from './api'
import type { ServiceStatus } from './domain'

export function useService() {
  const status = ref<ServiceStatus>()
  const busy = ref(false)
  const error = ref('')
  const summary = computed(() => {
    if (busy.value) return '正在连接'
    if (!status.value) return '服务未连接'
    if (status.value.environment === 'demo') return '演示环境 · 请勿使用真实资料'
    return status.value.mode === 'local' ? '已连接本地服务' : '已连接校园服务'
  })

  async function refresh() {
    if (busy.value) return
    busy.value = true
    error.value = ''
    status.value = undefined
    try {
      status.value = await getStatus()
    } catch (err) {
      error.value = err instanceof Error ? err.message : '连接失败，请稍后重试。'
    } finally {
      busy.value = false
    }
  }

  onShow(refresh)
  return { status, busy, error, summary, refresh }
}
