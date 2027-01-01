import type { DeskRow } from './desk'
import { ApiError } from './api.ts'
import { validDate } from './schedule.ts'

export const modules = {
  followup: '会议督办',
  meal: '陪餐管理',
  travel: '差旅与借款',
  purchase: '采购与对账',
  claim: '报账', leave: '请假', booking: '场馆预约', repair: '报修', announcement: '行政通知', meeting: '会议', food: '校园食安',
}
export const kinds = { todo: '待办提醒', progress: '业务进度' }
export const decisions = {
  accept: '已授权', reject: '已拒绝', ban: '微信已禁用', filter: '微信已过滤', off: '已关闭', none: '未授权',
}
export const deliveries = {
  inbox: '仅站内', queued: '排队中', sending: '投递中', retry: '待重试',
  sent: '微信已受理', failed: '投递失败', skipped: '已停止', unknown: '回执不确定',
}
type Module = keyof typeof modules
export type Kind = keyof typeof kinds
export interface WxStatus {
  enabled: boolean
  bound: boolean
  boundAt: string | null
  templates: { kind: Kind }[]
  subscriptions: { kind: Kind; remaining: number; decision: keyof typeof decisions; updatedAt: string | null }[]
}
export interface WxMessage {
  id: number
  module: Module
  objectId: number
  kind: Kind
  title: string
  summary: string
  createdAt: string
  readAt: string | null
  delivery: keyof typeof deliveries
  openable: boolean
  paymentBatchId?: number | null
  mealGap?: MealGap | null
}
export interface MealGap {hallId:number;date:string}
export interface Messages { unread: number; items: WxMessage[] }
export interface WxOverview {
  enabled: boolean
  bound: number
  counts: Record<keyof typeof deliveries, number>
  modules: { module: Module; total: number; sent: number; failed: number }[]
}

export type RecordTarget = Pick<DeskRow, 'kind' | 'id'> | { kind: 'payment'; id: number } | { kind:'meal-gap'; id:number; gap:MealGap }
export function applyRead(messages: Messages, item: WxMessage, latest: WxMessage): RecordTarget | null {
  const batch = latest.paymentBatchId
  const gap = latest.mealGap
  if (!latest.readAt || latest.id !== item.id || latest.module !== item.module || latest.objectId !== item.objectId ||
      (gap != null && (latest.module !== 'meal' || !validDate(gap.date) || !Number.isSafeInteger(gap.hallId) || gap.hallId <= 0)) ||
      (item.openable && latest.openable && (gap?.hallId !== item.mealGap?.hallId || gap?.date !== item.mealGap?.date)) ||
      (batch != null && (latest.module !== 'claim' || !Number.isSafeInteger(batch) || batch <= 0)) ||
      (item.openable && latest.openable && (batch ?? null) !== (item.paymentBatchId ?? null)) ||
      !Object.hasOwn(modules, latest.module) || !Number.isSafeInteger(latest.objectId) || latest.objectId <= 0) {
    throw new ApiError('消息已变更，请刷新列表。')
  }
  if (!item.readAt) messages.unread = Math.max(0, messages.unread - 1)
  const open = item.openable && latest.openable
  Object.assign(item, latest)
  if (!open) return null
  if (gap) return { kind:'meal-gap',id:latest.objectId,gap }
  if (batch != null) return { kind: 'payment', id: batch }
  // 复用工作台审批入口，读取最新报账单后再按当前权限选择待办、已办、本人申请或归档。
  return { kind: latest.module === 'claim' ? 'approval' : latest.module, id: latest.objectId }
}
