import { ApiError, frozenPage, request } from './api.ts'
import type { Claim } from './office'
import type { ContractDoc, Evidence, Finding } from './contract-review.ts'
import type { DocumentReview, Result } from './finance-review.ts'
import type { Entry, Item, Report } from './finance-clearance.ts'
import type { JointResult } from './joint-review.ts'
import type { itemStates } from './payments.ts'
import type { TravelRow, TravelEntry, TravelMoney } from '../../shared/travel.ts'
import type { Requirement, ThresholdBasis } from './reimbursement.ts'

export type Sheet = { school: string; claim: Claim; evidenceVersion: 1 | 0; sha256: string }
export type Part = {
  no: number; kind: 'original' | 'page' | 'reviews'; attachmentId: number; page: number
  size: number; sha256: string; name: string
}
export type MarkedFile = {
  id: number; name: string; pages: number; voucher: boolean
  marks: { e: Evidence; finding: Pick<Finding, 'title' | 'level'> }[]
}
type OriginalFacts = Pick<DocumentReview,'kind'|'number'|'date'|'totalCents'|'buyer'|'seller'|'lines'|'evidence'>
export type FrozenReviews = {
  clearedKeys: string[]; confirmedNoteIds: number[]
  originals: { id:number; voucher:{engineVersion:string; result:OriginalFacts|null} }[]
  marks: MarkedFile[]; review: Result; contracts: { documents: ContractDoc[] }; joint: JointResult; clearance: Report
  policy: { name: string; version: number }; band: { requirements: Requirement[] }
  risk: { version: number; thresholdCents: number; thresholdBasis: ThresholdBasis }
  flow: { ruleName: string; ruleVersion: number; requiredVersion: number; stages: number[]; requiredStages: number[]; coStages: number[] }
}
type Payment = {
  batchNo: string; state: keyof typeof itemStates; amountCents: number; paidOn: string; hasReceipt: boolean
  itemId: number; bankRef: string; reverseOn: string; reverseReason: string; reverseRef: string
  cashier: string; approver: string; receiptName: string; receiptSha256: string
  events: { itemId:number; actorName:string; action:string; note:string; createdAt:string }[]
  vouchers: { voucherNo: string; direction: number; entryDate: string; amountCents: number; originalNo: string
    debitCode: string; creditCode: string; summary: string; actorName: string }[]
}
type LinkedFile = { id:number; name:string; mediaType:string; sha256:string }
type Trip = Pick<TravelRow,'no'|'state'|'advanceCents'|'offsetCents'|'supplementCents'|'refundCents'> & {
  netPaidCents:number; proof:boolean
  money:(Omit<TravelMoney,'file'|'confirmed'> & {state:string;file:LinkedFile|null})[]
  entries:(Omit<TravelEntry,'summary'> & {kind:TravelMoney['kind']|'offset';actor:string})[]
}
type Portion = { batchNo:string; amountCents:number }
type Purchase = {
  no:string; invoiceNo:string; grossCents:number; remainingBlueCents:number; proof:boolean
  allocations:(Portion & {appliedCents:number})[]
  credits:{id:number; exchange:boolean; amountCents:number; reviewedAt:string; reviewer:string; opinion:string
    redNo:string; replacementNo:string; parts:Portion[]; red:LinkedFile|null; replacement:LinkedFile|null}[]
}
type Archive = {
  sha256: string; archiveNo: string; revisionId: number; parts: Part[]
  payments: Payment[]; followups: number
  asOf:string; travel:Trip|null; purchase:Purchase|null
  followupDetails: (Pick<Entry,'actor'|'decision'|'note'|'createdAt'> & {title:string})[]
}
export type Sealed = Archive & { state: 'sealed'; format: 1; reviews: FrozenReviews; claim: Claim; school: string }
export type ArchiveEvidence = Sealed | Archive & { state: 'legacy' | 'damaged'; format: number; reviews: null }

const sha = (value: string) => /^[a-f0-9]{64}$/i.test(value)
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const mismatch = () => new ApiError('档案清单与报账单不符或格式不受支持，请重新校验。')

export function approvedRecords(claim: Claim) {
  return claim.records.filter(r=>r.revision===claim.revision && r.decision==='approved').sort((a,b)=>a.stage-b.stage)
}

export function clearanceStatus(item: Item, reviews: FrozenReviews) {
  // 制度允许辅助提示直接通过，只有匹配本次审核的处置记录才算人工复核。
  if (item.level==='info') return '仅供参考'
  if (reviews.clearedKeys.includes(item.key) && reviews.clearance.history.some(row=>row.item.key===item.key))
    return '已处置'
  return reviews.clearance.formal ? '未处置' : '未记录处置'
}

export function validateSheet(data: Sheet, claim: Claim) {
  const item = data.claim
  if (!item?.archiveNo || item.archiveNo !== claim.archiveNo || item.id !== claim.id || item.amountCents !== claim.amountCents ||
    item.state !== 'archived' || item.revision !== claim.revision || item.claimNo !== claim.claimNo ||
    !(data.evidenceVersion === 1 ? sha(data.sha256) : data.evidenceVersion === 0 && data.sha256 === ''))
    throw mismatch()
  return data
}

// 只用校验过的冻结清单定位部件，绝不以当前附件顺序或同名文件替代。
export function validateEvidence(data: ArchiveEvidence, claim: Claim) {
  if (!data.archiveNo || data.archiveNo !== claim.archiveNo || data.revisionId !== claim.id ||
    !['sealed', 'legacy', 'damaged'].includes(data.state))
    throw mismatch()
  if (data.state !== 'sealed') {
    if (data.reviews || data.sha256 || data.parts.length || data.payments.length) throw mismatch()
    return data
  }
  validateSheet({...data, evidenceVersion:data.format},claim)
  const r = data.reviews
  if (data.format !== 1 || !sha(data.sha256) || !r ||
    r.policy?.version !== data.claim.ruleVersion || r.review?.claimAmountCents !== claim.amountCents ||
    !Array.isArray(r.marks) || !Array.isArray(data.parts)) throw mismatch()
  const ids = new Set(data.claim.attachments.map(f => f.id))
  const keys = new Set<string>()
  for (const [i,part] of data.parts.entries()) {
    const key = part.kind + '/' + part.attachmentId + '/' + part.page
    // 大型审核正文可能分片，原件和单页必须一对一。
    if (part.no !== i+1 || (part.kind!=='reviews' && keys.has(key)) || !positive(part.size) || !sha(part.sha256)
      || !['reviews', 'original', 'page'].includes(part.kind)
      || !(part.kind === 'reviews' ? part.attachmentId === 0 : ids.has(part.attachmentId))
      || !(part.kind === 'page' ? positive(part.page) : part.page === 0)) throw mismatch()
    keys.add(key)
  }
  if (!keys.has('reviews/0/0') || data.claim.attachments.some(f => !keys.has('original/' + f.id + '/0'))) throw mismatch()
  for (const file of r.marks) {
    if (!ids.delete(file.id) || !positive(file.pages) || file.pages > 30 || !Array.isArray(file.marks)) throw mismatch()
  }
  return data
}

export async function readEvidence(claim: Claim, signal: AbortSignal) {
  const data = await request<ArchiveEvidence>('claims/' + claim.id + '/archive-evidence', undefined, undefined, signal)
  signal.throwIfAborted()
  return validateEvidence(data, claim)
}

export function frozenPages(data: Sealed) {
  const pages: { file: MarkedFile; index: number; part: Part }[] = []
  const missing: string[] = []
  const byPage = new Map(data.parts.filter(p => p.kind === 'page').map(p => [p.attachmentId + '/' + p.page, p]))
  for (const attachment of data.claim.attachments) {
    const file = data.reviews.marks.find(f => f.id === attachment.id)
    if (!file) {
      if (['invoice', 'receipt', 'contract', 'voucher', 'acceptance'].includes(attachment.code) ||
        data.reviews.contracts.documents.some(c => c.id === attachment.id)) missing.push(attachment.name)
      continue
    }
    for (let index = 1; index <= file.pages; index++) {
      const part = byPage.get(file.id + '/' + index)
      if (part) pages.push({ file, index, part })
      else missing.push(file.name + ' 第 ' + index + ' 页')
    }
  }
  return { pages, missing }
}

export async function readFrozenPage(data: Sealed, id: number, index: number, signal: AbortSignal) {
  const part = data.parts.find(p=>p.kind==='page' && p.attachmentId===id && p.page===index)
  if (!part) throw new ApiError('此页在归档时未生成预览。')
  return frozenPage(data.revisionId,part.no,part.size,signal)
}
