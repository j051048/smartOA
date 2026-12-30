import type { MeetingExtra } from '../../shared/meeting-tasks'

export type Attendance = 'pending' | 'present' | 'late' | 'absent'
export interface MeetingRow {
  id: number
  no: string
  title: string
  place: string
  publisher: string
  unitName: string
  createdAt: string
  start: string
  end: string
  opens: string
  closes: string
  now: string
  phase: 'upcoming' | 'open' | 'closed'
  status: Attendance
  signedAt: string | null
}
export interface MeetingDetail extends MeetingRow, MeetingExtra { note: string }
export const filters = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待签到' },
  { key: 'signed', label: '已签到' },
  { key: 'absent', label: '缺席' },
] as const
export type MeetingFilter = typeof filters[number]['key']

export function attendanceLabel(row: MeetingRow) {
  if (row.status === 'pending') return row.phase === 'open' ? '可签到' : '待签到'
  return { present: '准时签到', late: '迟到签到', absent: '缺席' }[row.status]
}
export function period(from: string, to: string) {
  const end = from.slice(0, 10) === to.slice(0, 10) ? to.slice(11) : to.replace('T', ' ')
  return from.replace('T', ' ') + ' – ' + end
}
export function filterMeetings(rows: MeetingRow[], filter: MeetingFilter, query: string) {
  const text = query.trim().toLowerCase()
  return rows.filter(row => {
    if (filter === 'signed' ? !row.signedAt : filter !== 'all' && filter !== row.status) return false
    return [row.title, row.no, row.place, row.publisher, row.unitName, row.start].some(val => val.toLowerCase().includes(text))
  })
}
// Only submit a meeting-specific payload. Never forward a scanned URL, another meeting's code, or arbitrary QR text.
export function codeIssue(id: number, code: string) {
  const match = /^campus-meeting:v1:([1-9]\d*):[A-Za-z0-9_-]{43}$/.exec(code)
  if (!match) return '请扫描会场展示的会议签到二维码。'
  if (match[1] !== String(id)) return '二维码属于其他会议，请核对会议名称后重新扫码。'
  return ''
}
// Refresh at the server-reported change of phase. All decisions about attendance remain on the server.
export function nextPhaseDelay(row: MeetingRow) {
  if (row.status !== 'pending' || row.phase === 'closed') return
  const boundary = row.phase === 'upcoming' ? row.opens : row.closes
  const delay = Date.parse(boundary + ':00+08:00') - Date.parse(row.now + '+08:00')
  return Math.max(1000, Math.min(2147483000, delay + 250))
}
