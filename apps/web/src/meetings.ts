import type { Audience } from './announcements'
import type { MeetingExtra } from '../../shared/meeting-tasks'
import { validMoment } from './leaves.ts'

export type MeetingAudience = Audience & { now: string }
export type Draft = {
  title: string; place: string; note: string; start: string; end: string; opens: string; closes: string
  unitIds: number[]; userIds: number[]
}
export const phases = { upcoming: '未开放', open: '签到中', closed: '签到已截止' }
export const statuses = { pending: '待签到', present: '准时', late: '迟到', absent: '缺席' }
export type Phase = keyof typeof phases
export type Status = keyof typeof statuses
type Base = Omit<Draft, 'note' | 'unitIds' | 'userIds'> & {
  id: number; no: string; publisher: string; unitName: string; createdAt: string; now: string; phase: Phase
}
type RecordTime = { status: Status; signedAt: string | null }
export type MeetingRow = Base & RecordTime
export type HostedRow = Base & Record<Status | 'total', number>
export type Attendee = RecordTime & { id: number; name: string; unitName: string }
export type Detail = MeetingExtra & { note: string } & (MeetingRow | (HostedRow & { attendees: Attendee[]; bookingId:number|null }))
export type MeetingCode = { code: string; now: string; expiresAt: string }

export function validate(draft: Draft, now: string, count: number) {
  if (!draft.title.trim()) return '请填写会议主题。'
  if (!draft.place.trim()) return '请填写会议地点。'
  const { start, end, opens, closes } = draft
  if (![start, end, opens, closes].every(validMoment)) return '请填写 2000 至 2099 年有效的会议和签到时段，精确到分钟。'
  if (end <= start) return '会议结束时间应晚于开始时间。'
  if (opens > start) return '开放签到时间不能晚于会议开始时间。'
  if (closes <= start || closes > end) return '签到截止时间应晚于会议开始时间，且不晚于会议结束时间。'
  if (closes <= now) return '签到截止时间已过，请修改后再发布。'
  if (!count) return '请至少选择一名参会人。'
  return ''
}

export function matches(row: MeetingRow | HostedRow, text: string) {
  return [row.no, row.title, row.place, row.start, row.unitName, row.publisher].join(' ').toLowerCase()
    .includes(text.toLowerCase().trim())
}

// All incoming timestamps are in Beijing time. Use the server clock, independent of the browser's time zone.
export function until(now: string, target: string) {
  return Math.max(0, Date.parse(target + '+08:00') - Date.parse(now + '+08:00'))
}

export function codeWindow(stamp: Pick<MeetingCode, 'now' | 'expiresAt'>, closes: string) {
  const lifetime = until(stamp.now, stamp.expiresAt)
  return { lifetime, renew: lifetime < until(stamp.now, closes) ? Math.max(1000, lifetime - 30000) : null }
}
