export interface VenueHours { days: number[]; start: string; end: string }
export interface Venue {
  id: number; version: number; name: string; location: string; capacity: number; note: string
  enabled: boolean; hours: VenueHours[]
}
export interface VenueCatalog { now: string; venues: Venue[] }
type Period = { start: string; end: string }
export type SlotInput = Period & { venueId: number; people: number }
export type SlotCheck = { available: boolean; reason: string; now: string; conflicts: Period[]; pending: number }
export type Availability = { date: string; now: string; open: Period[]; busy: Period[]; free: Period[] }
export type BookingInput = SlotInput & { purpose: string }
export const bookingStates = {
  pending: '待审批', returned: '已退回', approved: '已批准', cancelled: '已取消', expired: '已过期', completed: '已结束',
}
export const bookingActions = {
  approve: '批准预约', return: '退回修改', resubmit: '修改重提', cancel: '取消预约',
}
export const bookingEvents = { ...bookingActions, create: '提交预约', link: '关联会议', complete: '使用结束', expire: '已过期', resubmit: '修改后重提' }
export type BookingAction = keyof typeof bookingActions
export type BookingRow = BookingInput & {
  id: number; no: string; version: number; venueName: string; location: string; applicant: string
  unitName: string; state: keyof typeof bookingStates; mine: boolean; todo: boolean; actions: BookingAction[]
  meetingId: number | null; meetingNo: string | null; meetingTitle: string | null
  direct: boolean; createdAt: string; updatedAt: string
}
export type Booking = BookingRow & {
  now: string; events: { version: number; action: keyof typeof bookingEvents; actor: string; note: string; createdAt: string }[]
}
export type BookingDecision = { version: number; note: string } & (
  { action: 'return' | 'approve' } | { action: 'cancel'; replacementPlace?: string } |
  { action: 'resubmit' } & BookingInput
)

export function hoursLabel(hours: VenueHours) {
  const days = [...hours.days].sort((a,b) => a - b)
  const labels = days.map(day => '一二三四五六日'[day - 1])
  const consecutive = days[days.length - 1] - days[0] + 1 === days.length
  const period = days.length === 7 ? '每天' : '周' +
    (days.length >= 3 && consecutive ? labels[0] + '至周' + labels[labels.length - 1] : labels.join('、'))
  return period + ' ' + hours.start + '–' + hours.end
}
export function slotIssue(input: SlotInput, capacity: number) {
  if (!input.venueId) return '请选择场馆。'
  const minutes = (Date.parse(input.end + ':00Z') - Date.parse(input.start + ':00Z')) / 60000
  if (!Number.isFinite(minutes) || minutes <= 0) return '结束时间须晚于开始时间。'
  if (minutes > 7 * 1440) return '单次预约最多 7 天。'
  if (!Number.isInteger(input.people) || input.people < 1 || input.people > capacity)
    return '请填写 1 至 ' + capacity + ' 人，不能超过场馆容量。'
  return ''
}
export function bookingIssue(item: BookingRow, input: BookingDecision) {
  if (item.version !== input.version || !item.actions.includes(input.action)) return '预约已更新，请刷新后处理。'
  if (input.action === 'return' && !input.note.trim()) return '请填写退回原因。'
  if ([...input.note.trim()].length > 300) return '请将说明控制在 300 字以内。'
  if (input.action === 'cancel' && item.meetingId &&
    (!input.replacementPlace?.trim() || [...input.replacementPlace.trim()].length > 120)) return '请填写 1 至 120 字的新会议地点。'
  return ''
}
export function bookingMatches(row: BookingRow, query: string) {
  const q = query.trim().toLowerCase()
  return !q || [row.no,row.venueName,row.location,row.applicant,row.unitName,row.purpose,row.meetingTitle,
    row.meetingNo,row.start,row.end,bookingStates[row.state]].some(value => value?.toLowerCase().includes(q))
}
