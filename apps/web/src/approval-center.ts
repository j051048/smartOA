import { approvers, type Role, type User } from './office.ts'

export const stages = [1, 2, 3, 4] as const
export type Stage = typeof stages[number]
export const modules = { claim: '报账', leave: '请假 / 销假', repair: '收费维修' }
export const statuses = { scheduled: '待生效', active: '生效中', expired: '已到期', revoked: '已撤销' }
export type Commit = (path: string, body: object, title: string, message: string) => Promise<boolean>
export const time = (value: string) => value.replace('T', ' ').slice(0, 16)
export const identity = (user: Pick<User, 'name' | 'username'>) => user.name + '（' + user.username + '）'
export interface Route {
  unitId: number
  version: number
  approvers: (number | null)[]
}
export interface ProxyForm {
  unitId: number
  stage: Stage
  userId: number
  agentId: number
  start: string
  end: string
  reason: string
}
export interface Delegate extends ProxyForm {
  id: number
  status: keyof typeof statuses
}
export interface Task {
  key: string
  module: keyof typeof modules
  objectId: number
  no: string
  stage: Stage
  unitId: number
  ownerId: number
  userId: number
  effectiveId: number
  current: boolean
  version: number
}
export interface Center {
  now: string
  routes: Route[]
  delegates: Delegate[]
  tasks: Task[]
  history: { id: number; action: string; actor: string; detail: string; reason: string; at: string }[]
}
export interface ImportPreview {
  total: number
  valid: number
  invalid: number
  digest: string
  rows: { row: number; username: string; name: string; unitCode: string; unitName: string;
    roles: Role[]; enabled: boolean; errors: string[] }[]
}

export function fileIssue(file: Pick<File, 'name' | 'size'>) {
  if (!/\.xlsx$/i.test(file.name)) return '请选择 .xlsx 格式的 Excel 文件。'
  return file.size > 0 && file.size <= 5 * 1024 * 1024 ? '' : '文件不能为空或超过 5 MB。'
}
export function canImport(preview?: ImportPreview) {
  return !!preview?.digest && preview.total > 0 && preview.total <= 100
    && preview.total === preview.valid && preview.invalid === 0 && preview.rows.length === preview.total
    && preview.rows.every(row => !row.errors.length)
}

export function candidates(users: User[], unitId: number, stage: Stage) {
  return users.filter(user => user.enabled && user.roles.includes(approvers[stage - 1])
    && (stage !== 1 || user.unitId === unitId))
}

export function proxyIssue(form: ProxyForm, now: string, delegates: Delegate[]) {
  if (form.userId && form.userId === form.agentId) return '本人不能代理自己。'
  if (form.end && form.end <= now) return '结束时间须晚于当前时间。'
  if (!form.start || !form.end) return ''
  if (form.start >= form.end) return '结束时间须晚于开始时间。'
  for (const row of delegates) {
    if (row.unitId !== form.unitId || row.status === 'revoked'
        || row.status === 'expired' || row.start >= form.end || row.end <= form.start) continue
    if (row.userId === form.userId) return '该审批人在此时段已有代理，请调整起止时间。'
    if (row.agentId === form.agentId) return '该代理人在此时段已有其他代理安排。'
    if (row.agentId === form.userId || row.userId === form.agentId) return '该时段不能连续转代理。'
  }
  return ''
}

export function sameGroup(a: Task, b: Task) {
  return a.unitId === b.unitId && a.stage === b.stage && a.userId === b.userId
}

export function recipients(users: User[], tasks: Task[], selected: Task[]) {
  if (!selected.length || selected.length > 100 || !selected.every(task => sameGroup(selected[0], task))) return []
  const first = selected[0]
  const excluded = new Set(selected.map(task => task.ownerId))
  const records = new Set(selected.map(task => task.module + ':' + task.objectId))
  for (const task of tasks) {
    if (!records.has(task.module + ':' + task.objectId)) continue
    excluded.add(task.userId)
    if (task.stage !== first.stage) excluded.add(task.effectiveId)
  }
  return candidates(users, first.unitId, first.stage).filter(user => !excluded.has(user.id))
}
