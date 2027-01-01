import type { UploadProgress } from '../../shared/material-upload'

export class ApiError extends Error {
  readonly disconnected: boolean
  readonly status: number
  constructor(message: string, disconnected = false, status = 0) {
    super(message)
    this.disconnected = disconnected
    this.status = status
  }
}

const key = 'campus-office.v1.session'
let generation = 0
export function sessionGeneration(){ return generation }
let token = ''
try { token = globalThis.sessionStorage?.getItem(key) ?? '' } catch { /* memory-only */ }
export function hasSession() { return !!token }

export function setToken(value = '') {
  generation++
  token = value
  try {
    if (value) globalThis.sessionStorage?.setItem(key, value)
    else globalThis.sessionStorage?.removeItem(key)
  } catch { /* 浏览器禁用存储时只保留当前页面的会话。 */ }
}

// Fetch has no request-byte events. Only the fixed same-origin attachment
// endpoint uses XHR. Never try a second transport after sending the body.
function uploadWithProgress(body: FormData, headers: Headers, signal: AbortSignal, progress: UploadProgress) {
  if (typeof XMLHttpRequest !== 'function' || typeof location === 'undefined') return
  const xhr = new XMLHttpRequest()
  if (!xhr.upload || !('onprogress' in xhr.upload)) return
  const url = new URL('/api/v1/attachments', location.origin).href
  return new Promise<Response>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const abort = () => xhr.abort()
    xhr.open('POST', url)
    headers.forEach((value, key) => xhr.setRequestHeader(key, value))
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) progress(event.loaded, event.total)
    }
    xhr.onerror = xhr.onabort = xhr.ontimeout = () => reject(new Error('上传失败'))
    xhr.onload = () => {
      if (xhr.responseURL !== url || !xhr.status) return reject(new Error('上传响应无效'))
      resolve(new Response(xhr.responseText || null, { status: xhr.status }))
    }
    xhr.onloadend = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort, { once: true })
    xhr.send(body)
  })
}

async function send(path: string, body?: object, method = body ? 'POST' : 'GET', signal?: AbortSignal, progress?: UploadProgress) {
  const credential = path === 'auth/login' ? '' : token
  const headers = new Headers()
  const multipart = body instanceof FormData
  if (body && !multipart) headers.set('Content-Type', 'application/json')
  if (credential) headers.set('Authorization', 'Bearer ' + credential)
  let response: Response
  try {
    // 批量导入计算密码哈希，电子档案逐份校验、打包，两者均可能耗时。
    const slow = path === 'admin/staff-import/confirm' || path === 'claims/archive/export' || path.startsWith('admin/commercial/statement') || /^claims\/\d+\/archive-(?:document|evidence)(?:\/|$)/.test(path)
    const timeout = AbortSignal.timeout(slow ? 120_000 : 15_000)
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
    const upload = path === 'attachments' && method === 'POST' && multipart && progress
      ? uploadWithProgress(body, headers, deadline, (sent, total) => {
        if (credential === token) progress(sent, total)
      }) : undefined
    response = await (upload ?? fetch('/api/v1/' + path, {
      method, headers, body: multipart ? body : body ? JSON.stringify(body) : undefined,
      signal: deadline, cache: 'no-store', redirect: 'error',
    }))
  } catch {
    throw new ApiError('无法连接本地服务，请启动后端后重试。', true)
  }
  if (credential && token !== credential && path !== 'auth/logout') throw new ApiError('登录状态已改变，请重新加载。')
  if (!response.ok) {
    if (response.status === 401 && credential && token === credential) {
      setToken()
      window.dispatchEvent(new Event('campus:expired'))
    }
    const error = await response.json().catch(() => null)
    throw new ApiError(typeof error?.message === 'string' ? error.message : '请求失败，请稍后重试。', response.status >= 500, response.status)
  }
  return response
}

export async function request<T>(path: string, body?: object, method?: 'PUT' | 'POST' | 'DELETE', signal?: AbortSignal, progress?: UploadProgress): Promise<T> {
  const session = token
  const response = await send(path, body, method, signal, progress)
  const data = await response.json().catch(() => null)
  // The response body can finish streaming after logout or an account switch.
  if (path !== 'auth/logout' && session !== token) throw new ApiError('登录状态已改变，请重新加载。')
  if (data === null) throw new ApiError('本地服务响应无效。', true)
  return data
}

export async function downloadAttachment(id: number, name: string) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('附件编号无效。')
  return download('attachments/' + id, name)
}

export async function repairPhoto(id: number, signal: AbortSignal) {
  const session = token
  if (!session || !Number.isSafeInteger(id) || id <= 0) throw new ApiError('照片编号无效。')
  const response = await send('attachments/' + id, undefined, 'GET', signal)
  const photo = await response.blob()
  if (session !== token || !photo.size || !['image/png', 'image/jpeg'].includes(photo.type.split(';')[0]))
    throw new ApiError('照片无效，请刷新后重试。')
  return photo
}

export type PageSource = boolean | 'joint' | 'receipt' | { previewTask: number }
export async function documentPage(claimId: number, fileId: number, page: number, signal: AbortSignal, source: PageSource = false) {
  const session = token
  const task = typeof source === 'object' ? source.previewTask : undefined
  if (!session || ![task ?? claimId, fileId, page].every(id => Number.isSafeInteger(id) && id > 0))
    throw new ApiError('无法打开该页，请重新读取报账单。')
  const section = source === 'receipt' ? 'brief/receipts' : source === 'joint' ? 'joint-review' : source ? 'review' : 'contracts'
  const path = task ? 'material-previews/' + task : 'claims/' + claimId + '/' + section + '/' + fileId
  const response = await send(path + '/pages/' + page, undefined, 'GET', signal)
  const image = await response.blob()
  if (session !== token || !image.size || image.type.split(';')[0] !== 'image/jpeg')
    throw new ApiError('页面无效，请重新读取或下载原件。')
  return image
}

export const contractPage = documentPage

export async function downloadStaffTemplate() {
  return download('admin/staff-import/template', '教职工导入模板.xlsx', undefined,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}

export async function downloadAttendance(id: number, no: string) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('会议编号无效。')
  return download('meetings/' + id + '/export', no + '-attendance.xlsx', {},
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}

export async function downloadReceipts(id: number, no: string, scope: 'all' | 'pending') {
  if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('通知编号无效。')
  return download('announcements/' + id + '/export', no + (scope === 'all' ? '-回执明细' : '-待回执名单') + '.xlsx',
    { scope }, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}

export async function downloadReview(id: number, claimNo: string, revision: number) {
  if (![id, revision].every(n => Number.isSafeInteger(n) && n > 0))
    throw new ApiError('请核对报账版本。')
  return download('claims/' + id + '/review/export', '财务审核-' + claimNo + '-R' + revision + '.xlsx',
    undefined, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}

export const exportLimit = 2000
export async function downloadArchiveBatch(body:object, batch:number, count:number) {
  const name = count > 1 ? '归档台账-第' + batch + '卷.xlsx' : '归档台账.xlsx'
  return download('claims/archive/export', name, body, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}
export async function downloadArchive(ids: number[]) {
  if (!ids.length || ids.length > exportLimit || new Set(ids).size !== ids.length
    || ids.some(id => !Number.isSafeInteger(id) || id <= 0))
    throw new ApiError('请筛选 1 至 2000 笔不重复的归档单据。')
  return download('claims/archive/export', '归档台账.xlsx', { ids })
}

function archivePath(id: number, part?: number) {
  if (![id, part ?? 1].every(n => Number.isSafeInteger(n) && n > 0)) throw new ApiError('档案编号无效。')
  return 'claims/' + id + '/archive-evidence/' + (part == null ? 'package' : 'parts/' + part)
}

export function downloadPackage(id: number, archiveNo: string, signal: AbortSignal) {
  return download(archivePath(id), archiveNo + '-电子档案.zip', undefined, 'application/zip', signal)
}

export function exportPath(id: number, job: string) {
  if (!Number.isSafeInteger(id) || id <= 0 || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job))
    throw new ApiError('档案导出任务无效，请刷新。')
  return 'claims/' + id + '/archive-evidence/exports/' + job
}

export async function receiveArchive(id: number, job: string, archiveNo: string, signal: AbortSignal) {
  return download(exportPath(id, job) + '/file', archiveNo + '-电子档案.zip', undefined, 'application/zip', signal)
}

export function downloadFrozenOriginal(id: number, part: number, name: string, signal: AbortSignal) {
  return download(archivePath(id, part), name, undefined, 'application/octet-stream', signal)
}

export async function frozenPage(id: number, part: number, size: number, signal: AbortSignal) {
  const session = token
  if (!session) throw new ApiError('请重新登录后读取档案。')
  const response = await send(archivePath(id, part), undefined, 'GET', signal)
  const image = await response.blob()
  signal.throwIfAborted()
  if (session !== token || !image.size || image.size !== size || image.type.split(';')[0] !== 'image/jpeg')
    throw new ApiError('冻结页与档案清单不符，请重新校验。')
  return image
}

export function downloadPayments() {
  return download('payments/export', '会计凭证与四方对账.xlsx', undefined,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}

export async function downloadTravelEntries(id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('差旅单号无效。')
  return download('travels/' + id + '/entries.xlsx','差旅凭证-' + id + '.xlsx',undefined,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}

export async function downloadBankReceipt(id: number, name: string) {
  if (!Number.isSafeInteger(id) || id <= 0 || !/\.(pdf|png|jpe?g)$/i.test(name)) throw new ApiError('回单编号或文件类型无效。')
  const mime = /\.pdf$/i.test(name) ? 'application/pdf' : /\.png$/i.test(name) ? 'image/png' : 'image/jpeg'
  return download('payments/items/' + id + '/receipt', name, undefined, mime)
}

export async function downloadStatement(month:string,signal:AbortSignal) {
  if(!/^20\d\d-(0[1-9]|1[0-2])$/.test(month))throw new ApiError('请先选择有效账期。')
  return download('admin/commercial/statement/export?month='+month,'学校AI月结-'+month+'.json',undefined,'application/json',signal)
}

async function download(path: string, name: string, body?: object, mime?: string, signal?: AbortSignal) {
  const session = token
  if (!session) throw new ApiError('请重新登录后下载。')
  const response = await send(path, body, undefined, signal)
  const type = response.headers.get('Content-Type')?.split(';')[0]
  if ((type === 'application/json' && mime !== type) || (mime && type !== mime))
    throw new ApiError('文件响应无效，请刷新后重试。')
  const file = await response.blob()
  signal?.throwIfAborted()
  if (!file.size || !session || session !== token) throw new ApiError('下载失败，请刷新后重试。')
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = name.replace(/[\\/:*?"<>|]/g, '_')
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000)
}

export function errorText(err: unknown) {
  return err instanceof ApiError ? err.message : '操作失败，请稍后重试。'
}
