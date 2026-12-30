import type { OfficeFile } from '../../shared/meeting-tasks'

export interface InboxRow {
  id: number
  no: string
  title: string
  publisher: string
  unitName: string
  due: string
  createdAt: string
  overdue: boolean
  readAt: string | null
  ackAt: string | null
  unread: boolean
  remindCount: number
  lastRemindAt: string | null
}
export interface InboxDetail extends InboxRow {
  body: string
  files: OfficeFile[]
}

export const filters = [
  { key: 'all', label: '全部' },
  { key: 'unread', label: '未读' },
  { key: 'read', label: '已读' },
  { key: 'pending', label: '待回执' },
  { key: 'acked', label: '已回执' },
] as const
export type InboxFilter = typeof filters[number]['key']

// 催办只重新点亮提醒，已读统计与筛选始终以首次阅读时间为准。
export function announcementAlerts(rows: InboxRow[] = []) {
  return rows.filter(row => row.unread && !row.ackAt).length
}
export function filterAnnouncements(rows: InboxRow[], filter: InboxFilter, query: string) {
  const q = query.trim().toLowerCase()
  return rows.filter(row => {
    if ((filter === 'read' && !row.readAt) || (filter === 'unread' && row.readAt)) return false
    if ((filter === 'pending' && row.ackAt) || (filter === 'acked' && !row.ackAt)) return false
    return !q || [row.title, row.no, row.unitName, row.publisher].some(value => value.toLowerCase().includes(q))
  })
}
export function receiptStatus(row: InboxRow) {
  return row.ackAt ? '已回执' : row.overdue ? '逾期待回执' : '待回执'
}
