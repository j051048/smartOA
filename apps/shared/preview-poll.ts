type State = { taskId: number; state: string; version: number }
type Status = { items: State[] }

// Poll only tasks already created by this draft. Never replay a user retry.
export async function previewProgress(items: State[], read: (path: string) => Promise<unknown>, failures: number) {
  const tasks = items.filter(item => item.state !== 'skipped')
  const ids = tasks.map(item => item.taskId)
  if (!tasks.some(t => t.state === 'running') || ids.length > 8 ||
      ids.some(id => !Number.isSafeInteger(id) || id <= 0) || new Set(ids).size !== ids.length)
    throw new Error('预审任务与材料不匹配，请重新读取。')
  let status: Status
  try {
    status = await read('material-previews?ids=' + ids.join(',')) as Status
  } catch (error) {
    // Stale policy, or a school service still running the previous release.
    const fault = error as { status?: number; disconnected?: boolean }
    if ([409, 404, 405].includes(fault?.status ?? 0)) return 'refresh'
    if (failures < 2 && (fault?.disconnected || fault?.status === 429 || (fault?.status ?? 0) >= 500)) return 'retry'
    throw error
  }
  if (!Array.isArray(status?.items) || status.items.length !== tasks.length ||
      !status.items.every((item, i) => item?.taskId === ids[i] && Number.isSafeInteger(item.version) &&
        item.version >= 0 && ['running', 'ready', 'failed'].includes(item.state)))
    throw new Error('预审任务状态有变，请重新读取。')
  return status.items.every((v, i) => v.state === tasks[i].state && v.version === tasks[i].version) ? 'same' : 'refresh'
}

export function pollDelay(unchanged: number) {
  return 2000 * 2 ** Math.min(unchanged, 2)
}
