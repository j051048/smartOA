import { getWorkbench } from './api'
import { tasks, type Workbench } from './workbench'

let version = 0
export function updateBadge(desk?: Workbench) {
  version++
  const count = tasks(desk).length
  if (count) uni.setTabBarBadge({ index: 1, text: count > 99 ? '99+' : String(count), fail: () => {} })
  else uni.removeTabBarBadge({ index: 1, fail: () => {} })
}

export async function refreshBadge() {
  const current = ++version
  try {
    const desk = await getWorkbench()
    if (version === current) updateBadge(desk)
  } catch {
    if (version === current) updateBadge()
  }
}
