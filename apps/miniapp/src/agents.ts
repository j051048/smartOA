import type { AgentInfo, AgentInput, AgentRun, AgentWallet } from '../../shared/agents'
import type { Attachment } from './office'

export const agentNames = { guide: '报账材料助手', invoice: '发票', receipt: '签收单', contract: '合同' }
export const agentIcons = { guide: 'desk-ke', invoice: 'desk-bill', receipt: 'desk-todo', contract: 'desk-doc' }
export const runStates = { running: '运行中', success: '已完成', refunded: '已退还' }
export const dimensions = { unit: '按部门', user: '按教师', agent: '按智能体' }

export function agentBlock(info: AgentInfo, wallet: AgentWallet | null) {
  if (!info.enabled) return '已停用'
  if (!info.allowed || !wallet) return '当前岗位不可用'
  if (wallet.balance < info.price) return '可用积分不足'
  return ''
}

export function agentInput(info: AgentInfo, text: string, file: Attachment | undefined, requestId: string): AgentInput | undefined {
  const base = { requestId, agent: info.code, price: info.price }
  if (info.code === 'guide') return text.trim() && text.trim().length <= 400 ? { ...base, text: text.trim() } : undefined
  if (file && Number.isSafeInteger(file.id) && file.id > 0) return { ...base, uploadId: file.id }
}

export function dateIssue(from: string, to: string) {
  const span = Date.parse(to) - Date.parse(from)
  if (!Number.isFinite(span) || span < 0) return '结束日期不能早于开始日期。'
  if (span > 365 * 86400000) return '每次最多查看 366 天。'
  return ''
}

export function usageTime(iso: string) {
  const millis = Date.parse(iso)
  return Number.isFinite(millis) ? new Date(millis + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : ''
}

// 只在本次导航中传递用户刚上传的原件，URL 不携带文件名、上传编号或识别结果。
let handoff: { owner: number; call: number; file: Attachment } | undefined
export function stageAgentFile(run: AgentRun, file: Attachment, owner: number) {
  handoff = undefined
  const { call } = run
  if (call.userId !== owner || run.uploadId !== file.id || call.state !== 'success' || call.agent === 'guide') return false
  handoff = { owner, call: call.id, file: { ...file, code: call.agent, label: agentNames[call.agent] } }
  return true
}
export function takeAgentFile(owner: number, id: number) {
  const staged = handoff
  handoff = undefined
  if (staged && staged.owner === owner && staged.call === id) return staged.file
}
