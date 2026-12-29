import { onScopeDispose, ref, shallowRef } from 'vue'
import { ApiError, errorText, request } from './api'
import { createReadGuard } from './scoped-read'

// 年度、历史版本、流水和试算均只接受最后一次读取。
export function useBudgetRead<T>() {
  const guard = createReadGuard()
  const data = shallowRef<T>()
  const busy = ref(false)
  const failure = ref('')
  onScopeDispose(() => guard.cancel())
  async function read(path: string, matches?: (result: T) => boolean) {
    const ticket = guard.begin()
    data.value = undefined
    failure.value = ''
    busy.value = true
    try {
      const result = await request<T>(path, undefined, undefined, ticket.signal)
      if (!guard.accepts(ticket)) return
      if (matches && !matches(result)) throw new ApiError('预算数据与查询条件不符，请刷新后重试。')
      data.value = result
    } catch (err) {
      if (guard.accepts(ticket)) failure.value = errorText(err)
    } finally {
      if (guard.accepts(ticket)) busy.value = false
    }
  }
  return { read, data, busy, failure }
}
