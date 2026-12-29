import { validDate, shiftDay } from './schedule.ts'
import { roles, type Role } from './office.ts'
import type { AgentAdmin, AgentCall, AgentChange, AgentDimension, AgentGroup, AgentQuota, AgentInfo, AgentInput } from '../../shared/agents'

export const dimensions: Record<AgentDimension,string> = {unit:'部门',user:'教师',agent:'智能体'}
export const stateLabel: Record<AgentCall['state'],string> = {running:'运行中',success:'成功',refunded:'已退还'}
export const scopeLabel: Record<AgentQuota['scope'],string> = {role:'岗位',unit:'部门',user:'个人'}
export const actionLabel: Record<AgentChange['action'],string> = {
  default:'默认月额度',quota:'设置月额度',remove:'移除单独额度',bonus:'当月补发',price:'智能体定价',
}
export function rangeIssue(from: string, to: string, today: string) {
  return !validDate(from) || !validDate(to) ? '请选择起止日期。'
    : from > to ? '结束日期不能早于开始日期。'
    : to > today ? '仅可查询今天及以前的调用。'
    : shiftDay(from,365) < to ? '每次最多查询 366 天。' : ''
}

export function csvFor(group: AgentDimension, rows: AgentGroup[]) {
  // Protect user-controlled names even when Excel strips leading whitespace.
  const cell = (s: string) => '"' + (/^[\s\0]*[=+\-@]/.test(s) ? "'" : '') + s.replaceAll('"','""') + '"'
  const data = rows.map(row => [cell(row.label),cell(row.key),row.calls,row.success,row.running,row.charged,row.refunded,row.net].join(','))
  return '\ufeff' + [dimensions[group]+',编号,调用次数,成功,运行中,扣减积分,退还积分,净消耗', ...data].join('\r\n')
}

export function quotaChoices(data: AgentAdmin, scope: AgentQuota['scope']) {
  if (scope === 'user') return data.people.map(p => ({ key:String(p.id),label:p.name+'（'+p.username+'） · '+p.unit }))
  const values = new Map<string,string>()
  for (const p of data.people) {
    if (scope === 'unit') values.set(String(p.unitId),p.unit)
    else for (const r of p.roles) values.set(r,roles[r as Role] || r)
  }
  return Array.from(values, ([key,label]) => ({key,label}))
}

export function changeIssue(body: AgentChange) {
  if (!body.reason.trim() || [...body.reason.trim()].length>200) return '请填写 1 至 200 字的调整原因。'
  if (['quota','remove'].includes(body.action) && (!body.scope || !body.key)) return '请选择额度适用对象。'
  if (body.action === 'remove') return ''
  const min = ['bonus','price'].includes(body.action) ? 1 : 0
  const max = body.action === 'price' ? 10000 : 1000000
  if (!Number.isSafeInteger(body.points) || body.points! < min || body.points! > max)
    return '请输入 '+min+' 至 '+max+' 的整数。'
  return ''
}

export function makeRunInput(agent: AgentInfo, text: string, id?: number): AgentInput {
  const base = { agent:agent.code, price:agent.price, requestId:crypto.randomUUID() }
  if (agent.code === 'guide') {
    if (!text.trim() || [...text.trim()].length>400) throw Error('请描述报账事项与金额，最多 400 字。')
    return { ...base,text:text.trim() }
  }
  if (!Number.isSafeInteger(id) || !id || id<1) throw Error('材料上传失败，请重新选择。')
  return { ...base,uploadId:id }
}
