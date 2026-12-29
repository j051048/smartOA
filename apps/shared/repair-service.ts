export const deliveryLabels = {
  none: '', inbox: '仅站内通知', queued: '服务号待发送', sending: '服务号发送中', retry: '服务号待重试',
  sent: '服务号已受理', failed: '服务号发送失败', denied: '服务号拒收', skipped: '服务号已停止发送', unknown: '服务号结果待核实',
} as const
export interface Followup {
  dueAt: string; lastAt: string; count: number; canRemind: boolean; declined: boolean
  delivery: keyof typeof deliveryLabels; reason: string; needsReassign: boolean
}
export interface Reminder {
  version: number; stage: string; actor: string; automatic: boolean; createdAt: string
}
export const alerts = { waiting: '超时未接单', declined: '工单拒接', delivery: '投递异常' }
export type Alert = keyof typeof alerts
export function deliveryIssue(info?: Followup) {
  return !!info && ['failed', 'denied', 'skipped', 'unknown'].includes(info.delivery)
}
type Ticket = { state: string; overdue: boolean; followup?: Followup }
export function inAlert(row: Ticket, alert: Alert | '') {
  if (alert === 'waiting') return row.state === 'assigned' && row.overdue
  if (alert === 'declined') return !!row.followup?.declined
  if (alert === 'delivery') return deliveryIssue(row.followup)
  return true
}
export function alertCounts(rows: Ticket[]) {
  return (Object.keys(alerts) as Alert[]).map(key => ({
    key, name: alerts[key], count: rows.filter(r => inAlert(r, key)).length,
  }))
}

export type OfficialStatus = { enabled: boolean; eligible: boolean; bound: boolean; boundAt: string | null }
export type OfficialLink = { url: string; expiresAt: string }
export type BindingAction = 'refresh' | 'start' | 'confirm' | 'unbind'
export interface BindingState {
  status?: OfficialStatus; link?: OfficialLink; busy: boolean; password: string; code: string; error: string; notice: string
}
export function newBinding(): BindingState {
  return { busy: false, password: '', code: '', error: '', notice: '' }
}
export function bindingHint(status: OfficialStatus) {
  if (!status.eligible) return '维保资格暂不可用，请联系行政核对名册和合约。'
  if (!status.enabled) return '学校暂未启用服务号提醒，请在工单列表查看派单。'
  if (status.bound) return '请保持关注学校服务号。工单权限以当前派单和维保资格为准。'
  return '绑定后可用微信服务号接收派单和催办。小程序微信登录需单独绑定。'
}
export function discardLink(model: BindingState) {
  model.link = undefined
  model.password = model.code = model.error = model.notice = ''
}

type BindingRequest = <T>(path: string, body?: object) => Promise<T>
export async function bindingRequest(model: BindingState, action: BindingAction, request: BindingRequest) {
  if (model.busy) return
  model.notice = model.error = ''
  const { status, link, password } = model
  const verifyCode = model.code.trim()
  if (action === 'confirm' || action === 'start') {
    if (!status?.enabled || !status.eligible || status.bound) { model.error = '请刷新绑定状态。'; return }
  }
  if (action === 'confirm') {
    if (!link || Date.parse(link.expiresAt) <= Date.now()) {
      discardLink(model)
      model.error = '授权链接已过期，请重新发起。'
      return
    }
    if (!/^[0-9]{8}$/.test(verifyCode)) { model.error = '请填写微信页面显示的 8 位确认码。'; return }
  }
  if (action === 'unbind' && !status?.bound) return
  if ((action === 'confirm' || action === 'unbind') && !password) { model.error = '请填写本人的校园账号密码。'; return }
  model.busy = true
  const path = 'repairs/official'
  try {
    if (action === 'start') {
      discardLink(model)
      const candidate = await request<OfficialLink>(path + '/start', {})
      if (!/^https:\/\/open\.weixin\.qq\.com\/connect\/oauth2\/authorize\?[!-~]+$/.test(candidate.url)
        || candidate.url.length > 1800 || !(Date.parse(candidate.expiresAt) > Date.now())) throw new Error('授权链接无效，请重新发起。')
      model.link = candidate
    } else {
      const confirm = action === 'confirm'
      const next = action === 'refresh' ? await request<OfficialStatus>(path)
        : await request<OfficialStatus>(path + '/' + action, confirm ? { password, verifyCode } : { password })
      model.status = next
      if (action !== 'refresh' || !next.enabled || !next.eligible || next.bound) discardLink(model)
      if (action !== 'refresh') model.notice = confirm ? '已绑定微信服务号。' : '已解除服务号绑定。'
    }
  } catch (e) {
    if (action === 'refresh') { discardLink(model); model.status = undefined }
    model.error = e instanceof Error ? e.message : '操作失败，请稍后重试。'
  } finally {
    model.password = ''
    model.busy = false
  }
}
