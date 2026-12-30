import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { errorText, request } from './api'
import { createReadGuard } from './scoped-read'

/** Shared request scoping, personal view and client paging. */
export function useCaseList<T extends { mine?: boolean; state?: string; todo?: boolean; overdue?: boolean; phase?: string }>(
  path: 'bookings' | 'repairs' | 'leaves' | 'announcements/sent' | 'announcements/inbox' | 'meetings/hosted' | 'meetings/mine' | 'meetings/tasks',
  mine: () => boolean, matches: (row: T, text: string) => boolean, pending = (row: T) => !!row.todo,
) {
  const guard = createReadGuard()
  const loading = ref(false)
  const failure = ref('')
  const data = shallowRef<T[]>([])
  const filter = ref<'all' | 'todo' | 'overdue'>('all')
  const keyword = ref('')
  const state = ref('')
  const page = ref(1)
  const pageSize = 10
  const scope = computed(() => mine() ? data.value.filter(r => r.mine) : data.value)
  const visible = computed(() => scope.value.filter(r => (filter.value === 'all' || (filter.value === 'todo' ? pending(r) : r.overdue))
    && (!state.value || r.state === state.value) && matches(r, keyword.value)))
  const pages = computed(() => Math.max(1, Math.ceil(visible.value.length / pageSize)))
  const rows = computed(() => visible.value.slice((page.value - 1) * pageSize, page.value * pageSize))
  watch([filter, keyword, state], () => { page.value = 1 })
  watch(pages, n => { page.value = Math.min(page.value, n) })

  async function read(silent = false) {
    const ticket = guard.begin()
    failure.value = ''
    loading.value = !silent
    try {
      const items = await request<T[]>(path, undefined, undefined, ticket.signal)
      if (guard.accepts(ticket)) data.value = items
    } catch (e) {
      if (guard.accepts(ticket)) { failure.value = errorText(e); data.value = [] }
    } finally { if (guard.accepts(ticket)) loading.value = false }
  }
  onMounted(() => { void read() })
  onBeforeUnmount(() => guard.cancel())
  return { loading, failure, filter, keyword, state, page, scope, visible, pages, rows, read }
}
