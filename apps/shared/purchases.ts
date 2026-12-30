export const purchaseStates = {pending:'待审批',contract:'待上传合同',review:'合同待审核',active:'采购执行中',rejected:'已退回',cancelled:'已撤销',closed:'已结清'}
export const batchStates = {pending:'待验收',returned:'验收退回',accepted:'待对账',matched:'已对账登记',claimed:'报账审批中',settled:'已核销'}
export const invoiceStates = {pending:'待财务核对',returned:'核对退回',reversed:'已全额红冲',verified:'待转报账',claimed:'报账审批中',rejected:'报账退回',settled:'已核销'}
export type PurchaseAction='approve'|'reject'|'cancel'|'contract'|'pass'|'return'|'deliver'|'accept'|'refuse'|'invoice'|'verify'|'deny'|'claim'|'close'|'red'|'redApprove'|'redDeny'|'stockIn'|'issue'|'count'
export interface PurchaseFile {id:number; name:string; size:number}
export interface PurchaseReview {state:'running'|'ready'|'failed'; lines:string[]; issues:string[]}
export interface PurchaseRow {
  id:number; no:string; title:string; supplier:string; person:string; unit:string; version:number; state:keyof typeof purchaseStates
  hallId:number|null; hall:string; budgetYear:number; projectCode:string; projectName:string; amountCents:number
  heldCents:number; acceptedCents:number; claimingCents:number; spentCents:number; warning:boolean
  mine:boolean; todo:boolean; task:string; createdAt:string
}
export interface PurchaseBatch {
  id:number; batchNo:string; date:string; items:string; amountCents:number; state:keyof typeof batchStates
  availableCents:number; settledCents:number; canStockIn:boolean
  receipt:PurchaseFile; invoiceId:number|null; canAccept:boolean; review:PurchaseReview
}
export interface PurchaseInvoice {
  id:number; invoiceNo:string; amountCents:number; batchIds:number[]; state:keyof typeof invoiceStates
  file:PurchaseFile|null; review:PurchaseReview; claimId:number|null; claimNo:string; archiveNo:string
  canVerify:boolean; canClaim:boolean; canRed:boolean; netCents:number
  allocations:PurchaseAllocation[]; credits:PurchaseCredit[]
}
export interface PurchaseDetail extends PurchaseRow {
  reason:string; contract:PurchaseFile|null; contractReview:PurchaseReview|null
  stocks:StockRow[]; movements:StockMovement[]
  actions:PurchaseAction[]; batches:PurchaseBatch[]; invoices:PurchaseInvoice[]
  history:{actor:string; action:string; note:string; createdAt:string}[]
}
export interface PurchaseBoard {today:string; canApply:boolean; halls:{id:number; name:string}[]; rows:PurchaseRow[]}
export interface PurchaseApply {
  requestId:string; title:string; reason:string; supplier:string; amountCents:number; hallId?:number
  budgetYear:number; budgetVersion:number; projectCode:string
}
export interface PurchaseInput {
  action:PurchaseAction; version:number; note:string
  allocations?:PurchaseAllocation[]; creditId?:number; replacementNo?:string; replacementUploadId?:number
  stockLines?:StockLine[]; stockId?:number; quantityMilli?:number; recipientId?:number
  uploadId?:number; batchNo?:string; date?:string; items?:string; amountCents?:number; batchId?:number
  invoiceNo?:string; batchIds?:number[]; invoiceId?:number; ruleVersion?:number; attachmentIds?:number[]; materialCodes?:string[]
}
export interface PurchaseAllocation {batchId:number; amountCents:number}
export interface PurchaseCredit {
  id:number; invoiceNo:string; amountCents:number; state:'pending'|'approved'|'denied'
  allocations:PurchaseAllocation[]; file:PurchaseFile|null; review:PurchaseReview; canVerify:boolean
  replacementNo:string; replacementFile:PurchaseFile|null; replacementReview:PurchaseReview|null
  note:string; opinion:string; createdAt:string
}
export interface StockLine {name:string; spec:string; unit:string; quantityMilli:number; amountCents:number}
export interface StockRow extends StockLine {
  id:number; purchaseId:number; purchaseVersion:number; purchaseNo:string; batchId:number; batchNo:string
  unitName:string; hall:string; supplier:string; balanceMilli:number; issuedMilli:number; adjustmentMilli:number
  canManage:boolean; createdAt:string
}
export interface StockMovement {
  id:number; stockId:number; action:'stockIn'|'issue'|'count'; beforeMilli:number; afterMilli:number
  deltaMilli:number; recipient:string; actor:string; note:string; createdAt:string
}
export interface StockBoard {stocks:StockRow[]; movements:StockMovement[]; recipients:{id:number; name:string; unitName:string}[]}
// GET purchases -> PurchaseBoard, POST purchases PurchaseApply -> PurchaseDetail, GET purchases/{id} -> PurchaseDetail
// POST purchases/{id}/actions PurchaseInput -> PurchaseDetail. Workbench.purchases:PurchaseRow[] only mine/todo.
// All amounts integer cents. Apply: existing budgets/options (published project mandatory). title<=100 reason<=500 supplier<=120. Omit hallId for general.
// All actions require version,action,note (1..500). Only add fields listed below. Actions array and row flags are authoritative.
// head approve/reject -> owner contract +uploadId -> finance pass/return after review. Cancel before any accepted delivery.
// active: owner deliver +batchNo (1..40),date (yyyy-mm-dd <=today),items (1..300 quantity/spec etc),amountCents,uploadId (receipt).
// head general or effective food fix for hall (head first / otherhead second) accept/refuse +batchId.
// owner invoice +invoiceNo (8 or 20 digits),amountCents,uploadId,batchIds (use all remaining) or allocations (1..6 accepted, sum exactly)
// finance verify/deny +invoiceId after OCR. Upon manual verify failed OCR allowed; mismatched invoice or amount must deny.
// owner claim +invoiceId,ruleVersion,attachmentIds,materialCodes: extras only (empty arrays ok). Precheck procurement amount for latest ruleVersion.
// Server auto-attaches invoice, contract where allowed, receipts mapped to formal rules or voucher (pilot). Add other required materials only.
// Status and claimId/no/archiveNo follow normal four stages. Returned claims: resubmit via same "claim" action, note explains correction.
// close after all committed batches settled (release unused remainder), automatic closed when full amount archived.
// Root/vendor/repairer no access. History action = localized display string. Preview lines/issue messages plain text. Upload via /attachments.
