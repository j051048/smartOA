import { batchStates, invoiceStates, purchaseStates, type PurchaseAction, type PurchaseBatch, type PurchaseDetail, type PurchaseInput, type PurchaseInvoice, type PurchaseRow } from '../../shared/purchases.ts'
import { formatAmount, toCents, type Precheck } from './reimbursement.ts'
import { validDate } from './schedule.ts'
import { checkUpload } from './claim-drafts.ts'

export const titles: Record<PurchaseAction,string> = {
  approve:'批准采购', reject:'退回申请', cancel:'撤销采购', contract:'上传合同', pass:'合同通过', return:'退回合同',
  deliver:'登记到货', accept:'验收通过', refuse:'验收退回', invoice:'登记发票', verify:'核对通过', deny:'退回发票',
  claim:'转报账', close:'结清采购',
}
export const negative = (act:PurchaseAction) => ['cancel','reject','return','refuse','deny'].includes(act)
export const batchRefs = (detail:PurchaseDetail, bill:PurchaseInvoice) =>
  detail.batches.filter(b=>bill.batchIds.includes(b.id)).map(b=>b.batchNo).join('、')
export function matches(row:PurchaseRow, query:string) {
  return [row.no,row.title,row.hall || '普通采购',row.projectCode,row.projectName,row.supplier,row.person,row.unit,purchaseStates[row.state],row.task]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase())
}
export function amountFor(batches:PurchaseBatch[], ids:number[]) {
  if (!ids.length || ids.length>6 || new Set(ids).size!==ids.length) return 0
  let sum=0
  for (const id of ids) {
    const batch=batches.find(b=>b.id===id && b.state==='accepted' && !b.invoiceId)
    if (!batch) return 0
    sum+=batch.amountCents
  }
  return sum
}
export function materials(policy:Precheck, count:number) {
  const exists=(code:string)=>policy.requirements.some(r=>r.code===code)
  const invoice=exists('invoice')?'invoice':'voucher'
  const receipt=exists('receipt')?'receipt':exists('voucher')?'voucher':''
  return policy.requirements.map(r=>({
    ...r, carried:Number(r.code===invoice)+(r.code===receipt?count:0)+Number(r.code==='contract'),
  }))
}

export type Extra = {code:string; file:File}
export function validateMaterials(preview:Precheck|undefined,bill:PurchaseInvoice,extras:Extra[]) {
  if (!preview || preview.category!=='procurement' || preview.amountCents!==bill.amountCents) return '请重新核对本次报账的材料制度。'
  if (preview.formal && !preview.confirmed) return '该金额档尚未确认，请联系财务。'
  const items=materials(preview,bill.batchIds.length)
  if (!items.some(r=>['invoice','voucher'].includes(r.code))) return '当前制度缺少发票材料类型，请联系财务。'
  if (extras.some(e=>e.code==='invoice'||!items.some(r=>r.code===e.code))) return '请核对补充材料类型，已登记的发票无需再上传。'
  for (const r of items) {
    const qty=r.carried+extras.filter(e=>e.code===r.code).length
    if (qty<r.min) return '请补充「'+r.label+'」，还缺 '+(r.min-qty)+' 份。'
    if (qty>r.max) return '「'+r.label+'」超出 '+r.max+' 份上限，请联系财务。'
  }
  return checkUpload(extras.map(e=>e.file),items.reduce((total,i)=>total+i.carried,0))
}

export const fields = () => ({
  title:'',reason:'',supplier:'',project:'',hallId:0,amount:'',date:'',items:'',note:'',batchNo:'',invoiceNo:'',
  batchIds:[] as number[],file:undefined as File|undefined,extras:[] as Extra[],
})
export type Form=ReturnType<typeof fields>
export function validate(detail:PurchaseDetail,action:PurchaseAction,f:Form,today:string,id:number,policy?:Precheck) {
  if (!detail.actions.includes(action)) return '当前节点已变化，请刷新后重试。'
  const batch=detail.batches.find(b=>b.id===id)
  const bill=detail.invoices.find(b=>b.id===id)
  if (action==='deliver') {
    if (!f.batchNo.trim() || !f.items.trim()) return '请填写批次号、品名、规格和数量。'
    if (!validDate(f.date) || f.date>today) return '请选择不晚于今天的到货日期。'
    const amount=toCents(f.amount)
    const pending=detail.batches.filter(b=>b.state==='pending').reduce((v,b)=>v+b.amountCents,0)
    if(!amount) return '请输入有效到货金额，最多两位小数。'
    const available=detail.amountCents-detail.acceptedCents-pending
    if(amount>available) return '超出可登记金额 ¥ '+formatAmount(Math.max(0,available))+'，请核对未验收批次。'
  }
  if (action==='invoice') {
    if (!f.batchIds.length || f.batchIds.length>6) return '请选择 1 至 6 批已验收且未对账的到货记录。'
    if (!/^(?:[0-9]{8}|[0-9]{20})$/.test(f.invoiceNo.trim())) return '发票号码应为 8 位或 20 位数字。'
    const total=amountFor(detail.batches,f.batchIds)
    if (!total || total!==toCents(f.amount)) return '发票金额必须等于所选批次的合计金额。'
  }
  if (['contract','deliver','invoice'].includes(action)) {
    if (!f.file) return '请选择本次办理的附件。'
    const err=checkUpload([f.file],0)
    if (err) return err
  }
  if (['accept','refuse'].includes(action) && !batch?.canAccept) return '此批次不可验收，请刷新。'
  if (['verify','deny'].includes(action) && !bill?.canVerify) return '此发票不可核对，请刷新。'
  if (action==='claim') {
    if (!bill?.canClaim) return '此发票不可转报账，请刷新。'
    const problem=validateMaterials(policy,bill,f.extras)
    if (problem) return problem
  }
  if (!f.note.trim() || [...f.note.trim()].length>500) return '请填写 1 至 500 字的办理说明。'
  return ''
}

// Keep each request scoped to this action, even after switching from another batch.
export function payload(action:PurchaseAction,version:number,f:Form,id:number,uploads:number[],ruleVersion?:number):PurchaseInput {
  const input={action,version,note:f.note.trim()}
  switch(action) {
    case 'contract':return {...input,uploadId:uploads[0]}
    case 'deliver':return {...input,batchNo:f.batchNo.trim(),date:f.date,items:f.items.trim(),amountCents:toCents(f.amount)!,uploadId:uploads[0]}
    case 'invoice':return {...input,invoiceNo:f.invoiceNo.trim(),amountCents:toCents(f.amount)!,batchIds:[...f.batchIds],uploadId:uploads[0]}
    case 'accept':case 'refuse':return {...input,batchId:id}
    case 'verify':case 'deny':return {...input,invoiceId:id}
    case 'claim':return {...input,invoiceId:id,ruleVersion,attachmentIds:uploads,materialCodes:f.extras.map(e=>e.code)}
    default:return input
  }
}
export { purchaseStates, batchStates, invoiceStates }
