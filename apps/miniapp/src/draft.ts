import { baseURL, currentUser } from './api'
import { isDraft } from './domain'
import type { Application, Attachment, User } from './office'
import type { BudgetSelection } from './budget'

interface DraftFields extends Application, Partial<BudgetSelection> {
  resubmissionNote?: string
  previousId?: number
  repairId?: number
  ruleVersion?: number
}

export interface CloudDraft extends DraftFields {
  id: number
  version: number
  createdAt: string
  updatedAt: string
  attachments: Attachment[]
}

export interface SaveDraft extends DraftFields {
  requestId: string
  attachmentIds: number[]
  materialCodes: string[]
}

export interface SavedDraft extends Application {
  resubmissionNote?: string
  cloud?: Pick<CloudDraft, 'id' | 'version' | 'updatedAt'>
  budgetSelection?: BudgetSelection
  attachments: Attachment[]
  previousId?: number
  repairId?: number
  ruleVersion?: number
  requestId: string
}

function key(user: User) {
  return 'campus:claim:draft:v2:' + baseURL + ':' + user.id + ':' + user.username
}

export function readDraft(): SavedDraft | undefined {
  const user = currentUser()
  if (!user) return
  try {
    const data: SavedDraft = uni.getStorageSync(key(user))
    if (isDraft(data) && typeof data.title === 'string' && typeof data.description === 'string'
      && (data.resubmissionNote === undefined || (typeof data.resubmissionNote === 'string' && data.resubmissionNote.length <= 1000))
      && (data.cloud === undefined || (Number.isSafeInteger(data.cloud?.id) && data.cloud.id > 0
        && Number.isSafeInteger(data.cloud.version) && data.cloud.version > 0 && typeof data.cloud.updatedAt === 'string'))
      && /^[a-zA-Z0-9_-]{12,64}$/.test(data.requestId)
      && (data.previousId === undefined || (Number.isSafeInteger(data.previousId) && data.previousId > 0))
      && (data.repairId === undefined || (Number.isSafeInteger(data.repairId) && data.repairId > 0 && data.category === 'repair'))
      && (data.ruleVersion === undefined || (Number.isSafeInteger(data.ruleVersion) && data.ruleVersion > 0))
      && Array.isArray(data.attachments) && data.attachments.length <= 8
      && data.attachments.every(f => Number.isSafeInteger(f?.id) && typeof f.name === 'string' && f.size > 0
        && (f.code === undefined || typeof f.code === 'string')
        && (f.label === undefined || typeof f.label === 'string'))) return data
  } catch {
    uni.showToast({ title: '无法读取本机草稿', icon: 'none' })
  }
}

export function saveDraft(draft: SavedDraft) {
  const user = currentUser()
  if (!user) return
  uni.showModal({
    title: '保存到本机',
    content: '将保存表单内容、凭证编号和材料类别，覆盖此账号上一份草稿。请勿在共用设备保存。',
    confirmText: '保存',
    confirmColor: '#00796f',
    success: ({ confirm }) => {
      if (!confirm || currentUser()?.id !== user.id) return
      try {
        uni.setStorageSync(key(user), draft)
        uni.showToast({ title: '已保存至我的草稿', icon: 'none' })
      } catch {
        uni.showToast({ title: '保存失败，请检查存储', icon: 'none' })
      }
    },
  })
}

export function discardDraft() {
  const user = currentUser()
  if (!user) return false
  try {
    uni.removeStorageSync(key(user))
    return true
  } catch {
    uni.showToast({ title: '无法删除本机草稿', icon: 'none' })
    return false
  }
}
