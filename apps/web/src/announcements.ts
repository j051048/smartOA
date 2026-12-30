import type { OfficeFile } from '../../shared/meeting-tasks'

export type Audience = {
  today: string
  units: { id: number; name: string }[]
  users: { id: number; name: string; unitId: number; unitName: string }[]
}
export type Draft = { title: string; body: string; due: string; unitIds: number[]; userIds: number[] }
type Announcement = {
  id: number; no: string; title: string; publisher: string; unitName: string
  due: string; createdAt: string; overdue: boolean; remindCount: number; lastRemindAt: string | null
}
type Receipt = { readAt: string | null; ackAt: string | null }
export type InboxRow = Announcement & Receipt & { unread: boolean }
export type SentRow = Announcement & { total: number; readCount: number; ackCount: number }
export type Recipient = Receipt & {
  id: number; name: string; unitName: string; available: boolean
  remindCount: number; lastRemindAt: string | null
}
export type InboxDetail = InboxRow & { body: string; files: OfficeFile[] }
export type SentDetail = SentRow & { body: string; files: OfficeFile[]; recipients: Recipient[] }

export function targets(users: Audience['users'], draft: Pick<Draft, 'unitIds' | 'userIds'>) {
  const units = new Set(draft.unitIds), people = new Set(draft.userIds)
  return users.filter(u => units.has(u.unitId) || people.has(u.id))
}
export function validate(draft: Draft, today: string, count: number) {
  if (!draft.title.trim()) return '请填写通知标题。'
  if (!draft.body.trim()) return '请填写通知正文。'
  if (!draft.due || draft.due < today || draft.due > '2099-12-31') return '请选择今天至 2099 年底之间的回执截止日期。'
  if (!count) return '请至少选择一名收件人，或选择有可接收人员的部门。'
  return ''
}
export function pending(row: SentRow | InboxRow) {
  return 'total' in row ? row.total > row.ackCount : !row.ackAt
}
export const filters = { all: '全部', unread: '未读', read: '已读', pending: '待回执', acknowledged: '已回执' }
export type ReceiptFilter = keyof typeof filters
export function matches(row: Recipient | InboxRow, filter: ReceiptFilter) {
  switch (filter) {
    case 'read': return !!row.readAt
    case 'unread': return !row.readAt
    case 'pending': return !row.ackAt
    case 'acknowledged': return !!row.ackAt
    default: return true
  }
}
export function canRemind(row: Recipient) { return !row.ackAt && row.available }
