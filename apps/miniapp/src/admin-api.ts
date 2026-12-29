import { request, requireUser } from './api'
import type { Roster, Kind, SentRow, SentDetail, Hosted, HostDetail, CodeStamp, NoticeInput, MeetingInput } from './admin-publishing'

export function manager() {
  const user = requireUser()
  if (user?.enabled && user.roles.some(r => r === 'administrator' || r === 'super_admin')) return user
}
export const audience = (kind: Kind) => request<Roster>(kind === 'notice' ? '/announcements/audience' : '/meetings/audience')
export const sent = () => request<SentRow[]>('/announcements/sent')
export const announcement = (id: number) => request<SentDetail>('/announcements/' + id)
export const publishNotice = (input: NoticeInput) => request<SentDetail>('/announcements', input)
export const remind = (id: number, requestId: string, userIds: number[]) =>
  request<{ sent: number; detail: SentDetail }>('/announcements/' + id + '/remind', { requestId, userIds })

export const hosted = () => request<Hosted[]>('/meetings/hosted')
export const attendance = (id: number) => request<HostDetail>('/meetings/' + id + '/attendance')
export const publishMeeting = (input: MeetingInput) => request<HostDetail>('/meetings', input)
export const issueCode = (id: number) => request<CodeStamp>('/meetings/' + id + '/code', {})
