export type Kind = 'todo' | 'progress'
type Decision = 'accept' | 'reject' | 'ban' | 'filter'
export interface SubscriptionRequest {
  requestId: string
  code: string
  decisions: Partial<Record<Kind, Decision>>
}
export interface WxConfig {
  enabled: boolean
  templates: { kind: Kind; templateId: string }[]
}
export interface WxStatus extends WxConfig {
  bound: boolean
  boundAt: string | null
  subscriptions: { kind: Kind; remaining: number; decision: Decision | 'off' | 'none'; updatedAt: string | null }[]
}

export const modules = {
  followup: '纪要任务',
  food: '校园食安',
  meal: '陪餐管理',
  purchase: '采购与对账',
  travel: '差旅与借款',
  claim: '报账', leave: '请假', repair: '报修', booking: '场馆预约', announcement: '行政通知', meeting: '会议',
}
export const kinds = { todo: '待办提醒', progress: '业务进度' }
export const deliveries = {
  inbox: '仅站内', queued: '微信排队中', sending: '微信发送中', retry: '微信待重试',
  sent: '微信已受理', failed: '微信发送失败', skipped: '已停止推送', unknown: '微信状态待确认',
}
export interface WxMessage {
  id: number
  module: keyof typeof modules
  objectId: number
  kind: Kind
  title: string
  summary: string
  createdAt: string
  readAt: string | null
  delivery: keyof typeof deliveries
  openable: boolean
  paymentBatchId?: number | null
  mealGap?: { hallId: number; date: string } | null
}
export function paymentGuide(message?: WxMessage) {
  return message?.openable === true && message.module === 'claim' && message.paymentBatchId != null &&
    Number.isSafeInteger(message.paymentBatchId) && message.paymentBatchId > 0
}
export interface Messages { unread: number; items: WxMessage[] }

export const messageFilters = [
  { key: 'all', label: '全部' }, { key: 'unread', label: '未读' },
  { key: 'todo', label: kinds.todo }, { key: 'progress', label: kinds.progress },
] as const
export type MessageFilter = typeof messageFilters[number]['key']
export function filterMessages(items: WxMessage[], filter: MessageFilter) {
  if (filter === 'all') return items
  return items.filter(item => filter === 'unread' ? !item.readAt : item.kind === filter)
}

// 微信落地参数只能指定消息编号，原单类型、编号和访问权限以服务端打开时返回的结果为准。
export function messageId(value: unknown) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return
  const id = Number(value)
  return Number.isSafeInteger(id) ? id : undefined
}

// 服务号链接仅保存工单编号及派单代次，禁止接受任意回跳地址。
export type RepairLanding = { id: number; assignment: number }
export function repairLanding(raw: unknown, version: unknown): RepairLanding | undefined {
  const id = messageId(raw)
  const assignment = messageId(version)
  if (id && assignment) return { id, assignment }
}

export function currentAssignment(target: RepairLanding, user: { id: number; roles: string[] }, repair: {
  id: number; assignment: number; providerId: number | null
}) {
  return user.roles.includes('vendor') && repair.providerId === user.id && target.id === repair.id
    && target.assignment === repair.assignment
}

export const subscriptionLabels = {
  accept: '已允许', reject: '已拒绝', ban: '微信已禁用', filter: '微信已过滤', off: '已停用', none: '未授权',
}

let inWechat = false
// #ifdef MP-WEIXIN
inWechat = true
// #endif
export const isWechat = inWechat
export const wechatHint = '请在微信小程序中使用此功能。'

export function wechatCode() {
  return new Promise<string>((resolve, reject) => {
    const fail = () => reject(new Error('未能获取微信登录凭证，请重试。'))
    if (!isWechat) return reject(new Error(wechatHint))
    // #ifdef MP-WEIXIN
    uni.login({
      provider: 'weixin',
      success: result => result.code ? resolve(result.code) : fail(),
      fail,
    })
    // #endif
  })
}

// 在点击事件中立即请求单个模板，拿到明确选择后再取新的登录凭证。
export async function requestSubscription(kind: Kind, templateId: string, requestId: string): Promise<SubscriptionRequest> {
  if (!isWechat) throw new Error(wechatHint)
  const choice = await new Promise<Decision>((resolve, reject) => {
    // #ifdef MP-WEIXIN
    if (!templateId || typeof uni.requestSubscribeMessage !== 'function') {
      reject(new Error('无法请求订阅，请检查模板配置或升级微信。'))
      return
    }
    uni.requestSubscribeMessage({
      tmplIds: [templateId],
      success(result) {
        const decision = (result as unknown as Record<string, unknown>)[templateId]
        if (decision === 'accept' || decision === 'reject' || decision === 'ban' || decision === 'filter') resolve(decision)
        else reject(new Error('微信未返回该模板的授权结果，请重新授权。'))
      },
      fail: result => reject(new Error('微信未完成授权，请检查订阅消息设置后重试。' + (result.errCode ? '（' + result.errCode + '）' : ''))),
    })
    // #endif
  })
  return { requestId, decisions: { [kind]: choice }, code: await wechatCode() }
}
