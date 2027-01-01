import { ApiError, exportPath, request } from './api.ts'
import type { InjectionKey } from 'vue'

export type ArchiveTask = {
  job: string; claimId: number; archiveNo: string; state: 'queued' | 'building' | 'ready' | 'failed' | 'sending'
  ahead: number; bytes: number; remainingSeconds: number
}
export const archiveSignal: InjectionKey<(open: boolean) => void> = Symbol('archive-exports')
// Keep only a hint to check the server after a page reload. Never store IDs or document bytes.
export function rememberExports(value?: boolean) {
  try {
    const key = 'campus-office.v1.archive-pending'
    if (value === undefined) return sessionStorage.getItem(key) === '1'
    if (value) sessionStorage.setItem(key, '1')
    else sessionStorage.removeItem(key)
  } catch { /* memory-only browsing */ }
  return !!value
}

function checked(task: ArchiveTask) {
  if (!task || typeof task.archiveNo !== 'string' || !/^DA-[A-Z0-9-]{1,64}$/.test(task.archiveNo)
    || typeof task.job !== 'string' || !['queued','building','ready','failed','sending'].includes(task.state)
    || ![task.ahead,task.bytes,task.remainingSeconds].every(n => Number.isSafeInteger(n) && n >= 0))
    throw new ApiError('导出任务响应无效，请重新读取。')
  exportPath(task.claimId, task.job)
  return task
}

export async function enqueueArchive(id: number, archiveNo: string) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('档案编号无效。')
  const result = await request<ArchiveTask>('claims/' + id + '/archive-evidence/exports', {})
  if (checked(result).claimId !== id || result.archiveNo !== archiveNo) throw new ApiError('档案版本有变化，请重新校验。')
  return result
}

export async function archiveTasks(signal: AbortSignal) {
  const data = await request<{items: ArchiveTask[]}>('claims/archive/exports', undefined, undefined, signal)
  if (!Array.isArray(data.items) || data.items.length > 3 || new Set(data.items.map(t => checked(t).job)).size !== data.items.length)
    throw new ApiError('导出任务清单无效，请重新读取。')
  return data.items
}

export function cancelArchive(task: ArchiveTask, signal: AbortSignal) {
  return request<{ok: boolean}>(exportPath(task.claimId, task.job), undefined, 'DELETE', signal)
}

export function exportText(task: ArchiveTask, elapsed: number) {
  const size = task.bytes < 1048576 ? Math.ceil(task.bytes/1024) + ' KB' : (task.bytes/1048576).toFixed(1) + ' MB'
  if (task.state === 'queued') return task.ahead ? '排队中 · 前面还有 ' + task.ahead + ' 份' : '等待可用打包名额'
  if (task.state === 'building') return task.bytes ? '正在打包 · 已生成 ' + size : '正在核验归档原件'
  if (task.state === 'failed') return '未生成，请移除后重新核验或直接下载。'
  if (task.state === 'sending') return '正在下载'
  const seconds = Math.max(0, task.remainingSeconds - elapsed)
  return seconds ? size + ' · ' + Math.floor(seconds/60) + ' 分 ' + seconds%60 + ' 秒后失效' : '已过期，请重新打包'
}
