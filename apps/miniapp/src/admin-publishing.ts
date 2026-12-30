import type { Audience, Draft, Recipient } from '../../web/src/announcements'
import type { Attendance, MeetingRow } from './meetings'
import type { MeetingExtra } from '../../shared/meeting-tasks'
export type { Audience, Recipient, SentDetail, SentRow } from '../../web/src/announcements'

export type Kind = 'notice' | 'meeting'
export type Selection = Pick<Draft, 'unitIds' | 'userIds'>
export type Roster = Audience & { now?: string }
export type MeetingTimes = Pick<MeetingRow, 'start' | 'end' | 'opens' | 'closes'>
export type Hosted = Omit<MeetingRow, 'status' | 'signedAt'> & Record<Attendance | 'total', number>
export type HostDetail = Hosted & MeetingExtra & {
  note: string; bookingId: number | null
  attendees: { id: number; name: string; unitName: string; status: Attendance; signedAt: string | null }[]
}
export type CodeStamp = { code: string; now: string; expiresAt: string }
export type AudienceInput = Selection & { recipientIds: number[]; requestId: string; attachmentIds?: number[] }
export type NoticeInput = Draft & AudienceInput
export type MeetingInput = MeetingTimes & AudienceInput & {
  title: string; place: string; note: string; venueId?: number; bookingId?: number
}
export const phases = { upcoming: '未开放', open: '签到中', closed: '已截止' }
export const statuses = { present: '准时', late: '迟到', pending: '待签到', absent: '缺席' }

// 发布与服务端使用相同的去重预览。同一部门下不会隐含选择子部门。
export function recipients(users: Audience['users'], scope: Selection) {
  const units = new Set(scope.unitIds), people = new Set(scope.userIds)
  return users.filter(p => units.has(p.unitId) || people.has(p.id))
}
export function canRemind(person: Recipient) { return person.available && !person.ackAt }

export function addMinutes(stamp: string, minutes: number) {
  const time = Date.parse(stamp.slice(0, 16) + ':00Z') + minutes * 60000
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 16) : ''
}
export function meetingTimes(start: string, end = addMinutes(start, 60)): MeetingTimes {
  return { start, end, opens: addMinutes(start, -15), closes: end }
}
export function windowIssue(form: MeetingTimes, now: string) {
  const { start, end, opens, closes } = form
  if (![start, end, opens, closes].every(v => /^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) && addMinutes(v,0) === v))
    return '请将会议和签到日期、时间填写完整。'
  if (end <= start) return '会议结束时间应晚于开始时间。'
  if (opens > start) return '开放签到时间不能晚于会议开始时间。'
  if (closes <= start || closes > end) return '签到截止时间应晚于开会时间，且不晚于会议结束时间。'
  if (closes <= now) return '签到截止时间已过，请调整。'
  return ''
}

// 会议的时间字段均为北京时间，手机的时区、墙钟偏差不影响到期判断。
export function distance(now: string, target: string) {
  const timestamp = (s: string) => Date.parse(s + (s.length === 16 ? ':00Z' : 'Z'))
  return Math.max(0, timestamp(target) - timestamp(now)) || 0
}
export function codeWindow(stamp: Pick<CodeStamp, 'now' | 'expiresAt'>, closes: string) {
  const untilClose = distance(stamp.now, closes)
  const lifetime = Math.min(90000, untilClose, distance(stamp.now, stamp.expiresAt))
  return { lifetime, renew: lifetime && lifetime < untilClose ? Math.max(1000, lifetime - 30000) : null }
}
export function nextPhase(row: Hosted) {
  if (row.phase === 'closed') return Infinity
  return Math.min(2147483000, Math.max(1000, distance(row.now, row.phase === 'open' ? row.closes : row.opens) + 250))
}
