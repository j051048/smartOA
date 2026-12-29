import { interval, validMoment } from './leaves.ts'

export type Range = { start: string; end: string }
export type Hours = Range & { days: number[] }
export type VenueInput = { name: string; location: string; capacity: number; note: string; enabled: boolean; hours: Hours[] }
export type Venue = VenueInput & { id: number; version: number }
export type VenueCatalog = { now: string; venues: Venue[] }
export type Availability = { date: string; now: string; open: Range[]; busy: Range[]; free: Range[] }
export type Slot = Range & { venueId: number; people: number }
export type BookingInput = Slot & { purpose: string }
export type SlotCheck = { available: boolean; reason: string; now: string; conflicts: Range[]; pending: number }
export const states = { pending: '待审批', returned: '已退回', approved: '已批准', cancelled: '已取消', expired: '已过期', completed: '已结束' }
export const actions = { approve: '批准', return: '退回', cancel: '取消预约', resubmit: '修改重提' }
export const events = { create: '提交预约', ...actions, link: '关联会议', complete: '使用结束', expire: '已过期' }
export type Action = keyof typeof actions
export type BookingRow = BookingInput & {
  id: number; no: string; version: number; venueName: string; location: string; applicant: string; unitName: string
  state: keyof typeof states; mine: boolean; todo: boolean; actions: Action[]; meetingId: number | null
  meetingNo: string | null; meetingTitle: string | null; direct: boolean; createdAt: string; updatedAt: string
}
export type Booking = BookingRow & { now: string; events: {
  version: number; action: keyof typeof events; actor: string; note: string; createdAt: string
}[] }
export const weekdays = ['一','二','三','四','五','六','日']
export const allDays = [1,2,3,4,5,6,7]

export function hoursLabel(h: Hours) {
  const days = [...h.days].sort().join('')
  const label = days === '1234567' ? '每天' : days === '12345' ? '周一至周五' : days === '67' ? '周末' :
    '周' + [...days].map(n => weekdays[Number(n)-1]).join('、')
  return label + ' ' + h.start + '–' + h.end
}
function countValid(n: number) { return Number.isInteger(n) && n >= 1 && n <= 10000 }
export function validateVenue(input: VenueInput) {
  if (!input.name.trim() || !input.location.trim()) return '请填写场馆名称和地点。'
  if (!countValid(input.capacity)) return '容量应为 1 至 10000 的整数。'
  if (!input.hours.length || input.hours.length > 28) return '请填写 1 至 28 段开放时间。'
  const time = /^([01]\d|2[0-3]):[0-5]\d$/
  for (const [index,h] of input.hours.entries()) {
    const label = '第 ' + (index+1) + ' 段'
    if (!h.days.length) return label + '请至少选择一个开放日。'
    if (!time.test(h.start) || !(time.test(h.end) || h.end === '24:00') || h.start >= h.end)
      return label + '时间无效，请用 HH:mm 格式填写。跨午夜请分两段。'
    if (input.hours.slice(0,index).some(r => r.days.some(d => h.days.includes(d)) && h.start < r.end && r.start < h.end))
      return label + '与前面同一天的开放时间重叠。'
  }
  return ''
}

export function toSlot(row: Slot): Slot {
  return { venueId: row.venueId, people: row.people, start: row.start, end: row.end }
}
export function validSlot(slot: Slot, venue: Venue | undefined, now: string) {
  if (!venue?.enabled || slot.venueId !== venue.id) return '请选择开放中的场馆。'
  if (!validMoment(slot.start) || !validMoment(slot.end) || slot.end <= slot.start) return '请填写正确的起止时间，结束须晚于开始。'
  if (slot.start < now) return '开始时间不能早于当前分钟。'
  if (Date.parse(slot.end+'Z') - Date.parse(slot.start+'Z') > 7*86400000) return '单次预约不能超过 7 天。'
  if (!countValid(slot.people) || slot.people > venue.capacity) return '使用人数应为 1 至 ' + venue.capacity + ' 的整数。'
  return ''
}
export function fromFree(date: string, range: Range) {
  const next = new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10)
  return {start:date+'T'+range.start, end:range.end==='24:00'?next+'T00:00':date+'T'+range.end}
}
export function canLink(row: BookingRow, now: string) {
  return row.state === 'approved' && !row.meetingId && !row.direct && row.start >= now
}
export function validateLink(row: BookingRow | undefined, now: string, period: Range, people: number) {
  if (!row || !canLink(row,now)) return '请选择尚未开始且未关联会议的已批准预约。'
  if (period.start < row.start || period.end > row.end) return '会议起止时间必须在所选预约时段内。'
  if (people > row.people) return '参会人数不能超过预约人数（' + row.people + ' 人）。'
  return ''
}
export function keywords(row: BookingRow) {
  return [row.venueName,row.location,row.purpose,row.applicant,row.unitName,row.no,row.meetingNo,row.meetingTitle,
    states[row.state],interval(row.start,row.end)].join(' ')
}
