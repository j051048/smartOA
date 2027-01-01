import { isPrecheck, isStatus, type Category } from './domain'
import { isBudgetOptions } from './budget'
import type { Schedule, ScheduleInput, Workbench } from './workbench'
import type { LoginResponse } from '../../shared/login'
import type { SignRequest, Signer } from '../../shared/claim-flow'
import type { Attachment, Claim, Decision, Notice, Scope, SubmitInput, User } from './office'
import type { CloudDraft, SaveDraft } from './draft'
import type { UploadProgress } from '../../shared/material-upload'
import type { ContractReport } from './contracts'
import type { PreviewInput, PreviewReport, PreviewCorrection } from './material-previews'
import type { Provider, Repair, RepairCreate, RepairDraft, RepairInput, RepairRow } from './repairs'
import type { FoodBoard, FoodDetail, FoodInput, FoodCreate } from '../../shared/food'
import type { MealBoard, MealDetail, MealSubmit, MealLedger } from '../../shared/meals'
import type { PurchaseBoard, PurchaseDetail, PurchaseApply, PurchaseInput, StockBoard } from '../../shared/purchases'
import type { TravelBoard, TravelDetail, TravelApply } from '../../shared/travel'
import type { TravelInput } from './travel'
import type { AgentCenter, AgentDimension, AgentInput, AgentRun, AgentUsage } from '../../shared/agents'
import type { Leave, LeaveRow, LeaveCheck, LeaveRequest, LeaveInput } from './leaves'
import type { Attendance } from '../../shared/leave-attendance'
import type { InboxDetail, InboxRow } from './announcements'
import type { MeetingRow, MeetingDetail } from './meetings'
import type { MeetingTask, MeetingTaskDetail, TaskDecision } from '../../shared/meeting-tasks'
import type { Kind, Messages, RepairLanding, SubscriptionRequest, WxConfig, WxMessage, WxStatus } from './wechat'
import type { Availability, VenueCatalog, SlotInput, SlotCheck, BookingInput, BookingDecision, BookingRow, Booking } from './venues'
import { archivePath, type ArchivePage } from '../../shared/archive-query.ts'

let endpoint = (import.meta.env.VITE_CAMPUS_API_BASE_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '')
// #ifdef H5
endpoint = ''
// #endif
export const baseURL = endpoint
const root = baseURL + '/api/v1'
const offline = '未连接到校园服务，请检查网络后重试。'
type Session = { token: string; user: User }
let session: Session | undefined
// Unauthenticated login requests have no bearer token to distinguish delayed responses.
let loginAttempt = 0

export function currentUser() {
  return session?.user
}

type Landing = number | RepairLanding
export function toLogin(expired = false, landing?: Landing) {
  ++loginAttempt
  session = undefined
  const target = typeof landing === 'number' ? 'message=' + landing
    : landing ? 'repair=' + landing.id + '&assignment=' + landing.assignment : ''
  const query = [expired && 'expired=1', target].filter(Boolean).join('&')
  uni.reLaunch({ url: '/pages/login/index' + (query ? '?' + query : '') })
}

export function requireUser() {
  const user = currentUser()
  if (!user) toLogin()
  return user
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请稍后重试。'
}

function responseError(status: number, data: unknown, token: string | undefined, landing?: Landing) {
  if (status === 401 && token && token === session?.token) toLogin(true, landing)
  const reason = (data as { message?: unknown } | null)?.message
  const fallback: Record<number, string> = {
    401: '登录已失效，请重新登录。', 403: '没有访问权限。', 404: '未找到该记录。',
    409: '数据有变动，请刷新后再试。', 413: '文件太大，请使用 5 MB 以内的凭证。',
    429: '操作频繁，请稍后再试。',
  }
  const message = typeof reason === 'string' && reason || fallback[status] || '服务暂不可用，请稍后重试。'
  return Object.assign(new Error(message), { status })
}

export function request<T>(path: string, data?: object, authenticated = true, landing?: Landing,
                           registerAbort?: (cancel: () => void) => void) {
  const token = authenticated ? session?.token : undefined
  return new Promise<T>((resolve, reject) => {
    if (authenticated && !token) return reject(new Error('请先登录校园账号。'))
    const task = uni.request({
      url: root + path,
      timeout: 12000,
      method: data ? 'POST' : 'GET',
      data,
      header: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      success(response) {
        if (token && token !== session?.token) return reject(new Error('当前账号已切换。'))
        if (response.statusCode !== 200) return reject(responseError(response.statusCode, response.data, token, landing))
        if (!response.data || typeof response.data !== 'object') return reject(new Error('服务返回的数据格式不正确。'))
        resolve(response.data as T)
      },
      fail: () => reject(Object.assign(new Error(offline), { disconnected: true })),
    })
    registerAbort?.(() => task.abort())
  })
}

async function signIn(path: string, credentials: object) {
  const attempt = ++loginAttempt
  const result = await request<LoginResponse<User>>(path, credentials, false)
  if (attempt !== loginAttempt) throw new Error('当前账号已切换。')
  if (!('token' in result)) {
    session = undefined
    if (path === '/auth/login' && (result.passwordChangeRequired || result.otpRequired))
      return result
    throw new Error('账号信息无效，暂时无法登录。')
  }
  if (!result.token || !result.user?.enabled || !Array.isArray(result.user.roles)) {
    throw new Error('账号信息无效，暂时无法登录。')
  }
  session = result
  return result.user
}

export function login(username: string, password: string, newPassword?: string, otp?: string) {
  return signIn('/auth/login', { username, password, ...(newPassword && { newPassword }), ...(otp && { otp }) })
}

export function getWechatConfig() {
  return request<WxConfig>('/auth/wechat/config', undefined, false)
}

export function wechatLogin(code: string) {
  return signIn('/auth/wechat/login', { code })
}

export function getWechatStatus() {
  return request<WxStatus>('/auth/wechat')
}

export function bindWechat(code: string, password: string) {
  return request<WxStatus>('/auth/wechat/bind', { code, password })
}

export async function unbindWechat(password: string) {
  const result = await request<{ ok: true }>('/auth/wechat/unbind', { password })
  session = undefined
  return result
}

export function subscribeWechat(input: SubscriptionRequest) {
  return request<WxStatus>('/auth/wechat/subscribe', input)
}

export function disableWechat(kind: Kind) {
  return request<WxStatus>('/auth/wechat/disable', { kind })
}

export function listMessages() {
  return request<Messages>('/messages')
}

export function readMessage(id: number) {
  return request<WxMessage>('/messages/' + id + '/read', {}, true, id)
}

export function getWorkbench() {
  return request<Workbench>('/workbench')
}

export function getAgentCenter() {
  return request<AgentCenter>('/agents')
}

export function runAgent(input: AgentInput) {
  return request<AgentRun>('/agents/runs', input)
}

export function getAgentRun(id: number) {
  return request<AgentRun>('/agents/runs/' + id)
}

export function getAgentUsage(filters: { from?: string; to?: string; group?: AgentDimension; key?: string; page?: number; mine?: boolean } = {}) {
  const query = Object.entries(filters).filter(([, value]) => value !== undefined && value !== '')
    .map(([name, value]) => name + '=' + encodeURIComponent(String(value))).join('&')
  return request<AgentUsage>('/agents/usage' + (query ? '?' + query : ''))
}

export function getTravels() {
  return request<TravelBoard>('/travels')
}
export function getTravel(id: number) {
  return request<TravelDetail>('/travels/' + id)
}
export function createTravel(data: TravelApply) {
  return request<TravelDetail>('/travels', data)
}
export function travelAction(id: number, data: TravelInput) {
  return request<TravelDetail>('/travels/' + id + '/actions', data)
}
export function getPurchases() {
  return request<PurchaseBoard>('/purchases')
}
export function getPurchaseStock() {
  return request<StockBoard>('/purchases/stock')
}
export function getPurchase(id: number) {
  return request<PurchaseDetail>('/purchases/' + id)
}
export function createPurchase(data: PurchaseApply) {
  return request<PurchaseDetail>('/purchases', data)
}
export function purchaseAction(id: number, data: PurchaseInput) {
  return request<PurchaseDetail>('/purchases/' + id + '/actions', data)
}

export function getFoodBoard() {
  return request<FoodBoard>('/food')
}
export function getFood(id: number) {
  return request<FoodDetail>('/food/' + id)
}
export function createFood(data: FoodCreate) {
  return request<FoodDetail>('/food', data)
}
export function foodAction(id: number, data: FoodInput) {
  return request<FoodDetail>('/food/' + id + '/actions', data)
}
export function getMeals(personal = false) {
  return request<MealBoard>(personal ? '/meals?personal=true' : '/meals')
}
export function getMealLedger(month: string, hallId?: number) {
  return request<MealLedger>('/meals/ledger?month=' + encodeURIComponent(month) + (hallId === undefined ? '' : '&hallId=' + hallId))
}
export function notifyMealGap(id: number, version: number) {
  return request<{ ok: true }>('/meals/requirements/' + id + '/notify', { version })
}
export function getMeal(id: number) {
  return request<MealDetail>('/meals/' + id)
}
export function submitMeal(id: number, data: MealSubmit) {
  return request<MealDetail>('/meals/' + id + '/submit', data)
}
export function remindMeal(id: number, data: { version: number }) {
  return request<MealDetail>('/meals/' + id + '/remind', data)
}

export function listVenues() {
  return request<VenueCatalog>('/venues')
}
export function getAvailability(id: number, date: string) {
  return request<Availability>('/venues/' + id + '/availability?date=' + encodeURIComponent(date))
}
export function checkAvailability(input: SlotInput) {
  return request<SlotCheck>('/bookings/check', input)
}
export function listBookings() {
  return request<BookingRow[]>('/bookings')
}
export function getBooking(id: number) {
  return request<Booking>('/bookings/' + id)
}
export function createBooking(input: BookingInput & { requestId: string }) {
  return request<Booking>('/bookings', input)
}
export function bookingAction(id: number, input: BookingDecision) {
  return request<Booking>('/bookings/' + id + '/actions', input)
}

export function listMeetings() {
  return request<MeetingRow[]>('/meetings/mine')
}
export function listMeetingTasks() {
  return request<MeetingTask[]>('/meetings/tasks')
}
export function getMeetingTask(id: number) {
  return request<MeetingTaskDetail>('/meetings/tasks/' + id)
}
export function decideMeetingTask(id: number, decision: TaskDecision) {
  return request<MeetingTaskDetail>('/meetings/tasks/' + id + '/actions', decision)
}
export function getMeeting(id: number) {
  return request<MeetingDetail>('/meetings/' + id)
}
export function checkInMeeting(id: number, code: string) {
  return request<MeetingDetail>('/meetings/' + id + '/check-in', { code })
}

export function listLeaves() {
  return request<LeaveRow[]>('/leaves')
}
export function getLeave(id: number) {
  return request<Leave>('/leaves/' + id)
}
export function checkLeave(period: { start: string; end: string; id?: number; kind?: Leave['kind'] }) {
  return request<LeaveCheck>('/leaves/check', period)
}
export async function ownAttendance(year: number, month: number) {
  const owner = currentUser()?.id
  const result = await request<Attendance>('/leaves/attendance?year=' + year + '&month=' + month + '&mine=true')
  if (!owner || result.scope !== 'self' || result.year !== year || result.month !== month ||
      !Array.isArray(result.entries) || result.entries.some(row => row.userId !== owner)) {
    throw new Error('无法确认个人考勤范围，请重新查询。')
  }
  return result
}
export function createLeave(data: LeaveRequest) {
  return request<Leave>('/leaves', data)
}
export function leaveAction(id: number, data: LeaveInput) {
  return request<Leave>('/leaves/' + id + '/actions', data)
}

export function listRepairs() {
  return request<RepairRow[]>('/repairs')
}
export function getRepair(id: number, assignment?: number) {
  if (assignment === undefined) return request<Repair>('/repairs/' + id)
  return request<Repair>('/repairs/' + id + '?assignment=' + assignment, undefined, true, { id, assignment })
}
export function remindRepair(id: number, version: number) {
  return request<Repair>('/repairs/' + id + '/remind', { version })
}
export function officialRequest<T>(path: string, body?: object) {
  return request<T>('/' + path, body)
}
export function getRepairDraft(id: number) {
  return request<RepairDraft>('/repairs/' + id + '/draft')
}
export function createRepair(data: RepairCreate) {
  return request<Repair>('/repairs', data)
}
export function listProviders() {
  return request<Provider[]>('/repairs/providers')
}
export function repairAction(id: number, data: RepairInput) {
  return request<Repair>('/repairs/' + id + '/actions', data)
}

export function listSchedules(from: string, to: string) {
  return request<Schedule[]>('/schedules?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to))
}

export function saveSchedule(data: ScheduleInput, requestId: string, prior?: Schedule) {
  if (prior && (prior.leaveId || prior.id < 1)) return Promise.reject(new Error('请从请假详情处理关联日程。'))
  if (prior) return request<Schedule>('/schedules/' + prior.id, { ...data, version: prior.version })
  return request<Schedule>('/schedules', { ...data, requestId })
}

export function setScheduleState(row: Schedule, state: Schedule['state'] | 'cancelled') {
  if (row.leaveId || row.id < 1) return Promise.reject(new Error('请从请假详情处理关联日程。'))
  return request<Schedule | { ok: true }>('/schedules/' + row.id + '/state', { version: row.version, state })
}

export async function getMe() {
  const user = await request<User>('/auth/me')
  if (!session || user.id !== session.user.id || !user.enabled || !Array.isArray(user.roles)) {
    toLogin(true)
    throw new Error('账号信息有变，请重新登录。')
  }
  session.user = user
  return user
}

export async function logout() {
  ++loginAttempt
  const leaving = session
  try {
    await request('/auth/logout', {})
  } finally {
    if (session === leaving) session = undefined
  }
}

export async function changePassword(currentPassword: string, newPassword: string) {
  await request('/auth/password', { currentPassword, newPassword })
  session = undefined
}

export async function getStatus() {
  const data = await request('/status', undefined, false)
  if (!isStatus(data)) throw new Error('服务信息不匹配，请检查连接。')
  return data
}

export async function precheck(category: Category, amountCents: number) {
  const data = await request('/reimbursements/precheck', { category, amountCents })
  if (!isPrecheck(data, category, amountCents)) throw new Error('预检结果与请求不匹配，请重试。')
  return data
}

export async function getBudgetOptions() {
  const data = await request('/budgets/options')
  if (!isBudgetOptions(data, currentUser()?.unitId)) throw new Error('预算信息与当前部门不匹配，请刷新重试。')
  return data
}

export function uploadAttachment(filePath: string, file?: File, progress?: UploadProgress) {
  const token = session?.token
  return new Promise<Attachment>((resolve, reject) => {
    if (!token) return reject(new Error('请先登录校园账号。'))
    const task = uni.uploadFile({
      url: root + '/attachments', filePath, name: 'file', timeout: 45000,
      // #ifdef H5
      file,
      // #endif
      header: { Authorization: 'Bearer ' + token },
      success({ statusCode, data }) {
        if (token !== session?.token) return reject(new Error('当前账号已切换。'))
        let file: Attachment | undefined
        try { file = typeof data === 'string' ? JSON.parse(data) : data } catch { /* 非 JSON 错误交给状态码处理 */ }
        if (statusCode !== 200) return reject(responseError(statusCode, file, token))
        if (!file?.id || !file.name || !file.size) return reject(new Error('无法确认上传结果，请重试。'))
        resolve(file)
      },
      fail: () => reject(new Error('上传失败，请检查网络后重试。')),
    })
    if (progress && task?.onProgressUpdate) {
      // Older hosts can expose a stub even though the upload has already started.
      try {
        task.onProgressUpdate(event => {
          if (token === session?.token) progress(event.totalBytesSent, event.totalBytesExpectedToSend)
        })
      } catch { /* Keep the original request and text-only transfer state. */ }
    }
  })
}

export function download(path: string) {
  const token = session?.token
  return new Promise<string>((resolve, reject) => {
    if (!token) return reject(new Error('请先登录校园账号。'))
    uni.downloadFile({
      url: root + path, timeout: 45000,
      header: { Authorization: 'Bearer ' + token },
      success({ statusCode, tempFilePath }) {
        if (token !== session?.token) return reject(new Error('当前账号已切换。'))
        if (statusCode !== 200) return reject(responseError(statusCode, null, token))
        if (!tempFilePath) return reject(new Error('未获取到文件，请重试。'))
        resolve(tempFilePath)
      },
      fail: () => reject(new Error('文件下载失败，请检查网络后重试。')),
    })
  })
}

export function downloadAttachment(id: number) {
  return download('/attachments/' + id)
}

export function previewMaterials(input: PreviewInput) {
  return request<PreviewReport>('/material-previews', input)
}

export function correctMaterial(taskId: number, input: PreviewCorrection) {
  return request<{ ok: true }>('/material-previews/' + taskId + '/corrections', input)
}

export function downloadMaterialPage(taskId: number, page: number) {
  return download('/material-previews/' + taskId + '/pages/' + page)
}

export function getContracts(id: number) {
  return request<ContractReport>('/claims/' + id + '/contracts')
}

export function downloadContractPage(id: number, attachmentId: number, page: number) {
  return download('/claims/' + id + '/contracts/' + attachmentId + '/pages/' + page)
}

export function listArchived(page:number,size:number,keyword:string,snapshot=0,terms=false,processed=false) {
  return request<ArchivePage>('/'+archivePath(page,size,{keyword},snapshot,terms,processed))
}

export function listClaims(scope: Scope|'processedOpen') {
  return request<Claim[]>('/claims?scope=' + scope)
}

export function getClaim(id: number) {
  return request<Claim>('/claims/' + id)
}

export function submitClaim(input: SubmitInput) {
  return request<Claim>('/claims', input)
}

export function getResubmissions(id: number) {
  return request<{ items: import('./office').Resubmission[] }>('/claims/' + id + '/resubmissions')
}

export function getFinanceClearance(id: number) {
  return request<import('./office').ClearanceStatus>('/claims/' + id + '/clearance')
}

export function listClaimDrafts() {
  return request<CloudDraft[]>('/claim-drafts')
}

export function getClaimDraft(id: number) {
  return request<CloudDraft>('/claim-drafts/' + id)
}

export function createClaimDraft(input: SaveDraft) {
  return request<CloudDraft>('/claim-drafts', input)
}

export function updateClaimDraft(id: number, input: SaveDraft & { version: number }) {
  return request<CloudDraft>('/claim-drafts/' + id, input)
}

export function remindClaimPolicy(id: number, version: number) {
  return request<{ state: 'sent' | 'already' | 'ready' | 'changed'; ruleVersion: number }>(
    '/claim-drafts/' + id + '/policy-reminder', { version })
}

export function deleteClaimDraft(id: number, input: { version: number }) {
  return request<{ ok: true }>('/claim-drafts/' + id + '/discard', input)
}

export function submitClaimDraft(id: number, input: { version: number }) {
  return request<Claim>('/claim-drafts/' + id + '/submit', input)
}

export function decide(id: number, stage: number, decision: Decision, opinion: string, version?: number) {
  return request<Claim>('/claims/' + id + '/decisions', { stage, decision, opinion, ...(version === undefined ? {} : { version }) })
}

export function listSigners(id: number) {
  return request<{ items: Signer[] }>('/claims/' + id + '/signers')
}

export function addSigner(id: number, input: SignRequest) {
  return request<Claim>('/claims/' + id + '/signers', input)
}

export function unreadCount() {
  return request<{ unread: number }>('/notifications/unread')
}

export function listNotices() {
  return request<{ unread: number; items: Notice[] }>('/notifications')
}

export function openNotice(id: number) {
  return request<Claim>('/notifications/' + id + '/open', {})
}

export function readAllNotices() {
  return request<{ ok: boolean }>('/notifications/read-all', {})
}

export function listAnnouncements() {
  return request<InboxRow[]>('/announcements/inbox')
}

export function openAnnouncement(id: number) {
  return request<InboxDetail>('/announcements/' + id + '/open', {})
}

export function ackAnnouncement(id: number) {
  return request<InboxDetail>('/announcements/' + id + '/ack', {})
}
