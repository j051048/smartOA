import { request } from './api'
import { withMissing } from '../../shared/desk-query'
import { tasks, type Workbench } from './workbench'

let version = 0
export function updateBadge(desk?: Workbench) {
  version++
  const count = withMissing(tasks(desk).length,desk?.claimTotals)
  if (count) uni.setTabBarBadge({ index: 1, text: count > 99 ? '99+' : String(count), fail: () => {} })
  else uni.removeTabBarBadge({ index: 1, fail: () => {} })
}

export async function refreshBadge() {
  const current = ++version
  try {
    const desk = await request<Workbench>('/workbench?view=home')
    if (version === current) updateBadge(desk)
  } catch {
    if (version === current) updateBadge()
  }
}
