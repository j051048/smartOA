import { batchStates, invoiceStates, purchaseStates, type PurchaseAction, type PurchaseBatch, type PurchaseDetail, type PurchaseInput, type PurchaseInvoice, type PurchaseRow, type StockRow, type PurchaseAllocation } from '../../shared/purchases.ts'
import { formatAmount, toCents, type Precheck } from './reimbursement.ts'
import { validDate } from './schedule.ts'
import { checkUpload } from './claim-drafts.ts'

export const titles: Record<PurchaseAction,string> = {
  approve:'批准采购', reject:'退回申请', cancel:'撤销采购', contract:'上传合同', pass:'合同通过', return:'退回合同',
  deliver:'登记到货', accept:'验收通过', refuse:'验收退回', invoice:'登记发票', verify:'核对通过', deny:'退回发票',
  claim:'转报账', close:'结清采购', red:'登记红字发票', redApprove:'通过红冲', redDeny:'退回红冲',
  stockIn:'物资入库',issue:'领用出库',count:'库存盘点',
}
export const negative = (act:PurchaseAction) => ['cancel','reject','return','refuse','deny','redDeny'].includes(act)
export const batchRefs = (detail:PurchaseDetail, bill:PurchaseInvoice) =>
  detail.batches.filter(b=>bill.batchIds.includes(b.id)).map(b=>b.batchNo).join('、')
export const allocated = (detail:PurchaseDetail, shares:PurchaseAllocation[]) =>
  shares.filter(s=>s.amountCents>0).map(s=>(detail.batches.find(b=>b.id===s.batchId)?.batchNo ?? '批次 '+s.batchId)
    +' ¥ '+formatAmount(s.amountCents)).join('、')
export const creditStates = {pending:'红冲待核对',approved:'红冲通过',denied:'红冲退回'}
export const stockMatches=(row:StockRow,query:string)=>[row.name,row.spec,row.batchNo,row.purchaseNo,row.unitName,
  row.hall||'普通采购',row.supplier].join(' ').toLowerCase().includes(query.trim().toLowerCase())
export function matches(row:PurchaseRow, query:string) {
  return [row.no,row.title,row.hall || '普通采购',row.projectCode,row.projectName,row.supplier,row.person,row.unit,purchaseStates[row.state],row.task]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase())
}
export function batchBalance(b:PurchaseBatch,bill?:PurchaseInvoice) {
  if(bill) return bill.allocations.find(a=>a.batchId===b.id)?.amountCents ?? 0
  return b.availableCents ?? (b.state==='accepted'&&!b.invoiceId?b.amountCents:0)
}
export const yuan=(cents:number)=>(cents/100).toFixed(2)
export function amountFor(batches:PurchaseBatch[], ids:number[], shares:Record<number,string>={},bill?:PurchaseInvoice) {
  if (!ids.length || ids.length>6 || new Set(ids).size!==ids.length) return 0
  let sum=0
  for (const id of ids) {
    const batch=batches.find(b=>b.id===id)
    if (!batch) return 0
    const balance=batchBalance(batch,bill)
    const cents=shares[id]===undefined?balance:toCents(shares[id])
    if(!cents || cents>balance)return 0
    sum+=cents
  }
  return sum
}
export function quantityMilli(text:string) {
  const match=/^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(text.trim())
  if(!match)return null
  const value=Number(match[1])*1000+Number((match[2]??'').padEnd(3,'0'))
  return value<=1_000_000_000?value:null
}
export const quantityText = (milli:number) => (milli/1000).toLocaleString('zh-CN',{maximumFractionDigits:3})
export const stockLine=(cents=0)=>({name:'',spec:'',unit:'',quantity:'',amount:cents?yuan(cents):''})
export const stockTotal=(lines:ReturnType<typeof stockLine>[])=>lines.reduce((sum,line)=>sum+(toCents(line.amount)??0),0)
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
  if (!preview || preview.category!=='procurement' || preview.amountCents!==(bill.netCents??bill.amountCents)) return '请重新核对本次报账的材料制度。'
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
  shares:{} as Record<number,string>,replacementNo:'',replacement:undefined as File|undefined,
  lines:[] as ReturnType<typeof stockLine>[],quantity:'',recipientId:0,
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
  if (action==='invoice'||action==='red') {
    if (action==='red' && !bill?.canRed) return '此票当前不能红冲，请刷新核对。'
    if (!f.batchIds.length || f.batchIds.length>6) return '请选择 1 至 6 批可用的到货记录。'
    if (!/^(?:[0-9]{8}|[0-9]{20})$/.test(f.invoiceNo.trim())) return '发票号码应为 8 位或 20 位数字。'
    if(action==='red' && f.invoiceNo.trim()===bill?.invoiceNo)return '红票号码不能与原票相同。'
    const total=amountFor(detail.batches,f.batchIds,f.shares,action==='red'?bill:undefined)
    if (!total) return '请按批次填写本次金额，须大于零且不超过各批次余额。'
    if (total!==toCents(f.amount)) return '发票金额必须等于所选批次的合计金额。'
  }
  if (['contract','deliver','invoice','red'].includes(action)) {
    if (!f.file) return '请选择本次办理的附件。'
    const err=checkUpload([f.file],0)
    if (err) return err
  }
  if(action==='red'&&bill?.state==='settled'){
    if(!/^(?:[0-9]{8}|[0-9]{20})$/.test(f.replacementNo.trim()) ||
      [bill.invoiceNo,f.invoiceNo.trim()].includes(f.replacementNo.trim()))return '请填写与原票、红票不同的换开蓝票号码。'
    if(!f.replacement)return '请上传等额换开的蓝票。'
    const err=checkUpload([f.replacement],0)
    if(err)return err
  }
  if(action==='stockIn'){
    if(!batch?.canStockIn)return '此批次当前不可入库，请刷新核对。'
    if(!f.lines.length||f.lines.length>30)return '请登记 1 至 30 行入库物资。'
    const seen=new Set<string>()
    for(const [i,line] of f.lines.entries()){
      if(!line.name.trim()||!line.unit.trim())return '请填写第 '+(i+1)+' 行的品名和计量单位。'
      const key=JSON.stringify([line.name.trim(),line.spec.trim(),line.unit.trim()])
      if(seen.has(key))return '第 '+(i+1)+' 行的品名、规格和单位与前面重复，请合并数量和金额。'
      seen.add(key)
      if(!quantityMilli(line.quantity))return '第 '+(i+1)+' 行数量须大于零，最多 3 位小数。'
      if(!toCents(line.amount))return '请填写第 '+(i+1)+' 行的含税金额。'
    }
    if(stockTotal(f.lines)!==batch.amountCents)return '入库金额合计须与本批验收金额一致。'
  }
  if(action==='issue'||action==='count'){
    const stock=detail.stocks.find(s=>s.id===id)
    if(!stock?.canManage)return '此物资当前不可办理，请刷新核对。'
    const milli=quantityMilli(f.quantity)
    if(milli===null)return '数量范围 0 到 100 万，最多 3 位小数。'
    if(action==='issue'){
      if(!milli||milli>stock.balanceMilli)return '领用量须大于零且不超过账面库存。'
      if(!f.recipientId)return '请选择领用人。'
    }
  }
  if(action==='redApprove'||action==='redDeny'){
    const credit=detail.invoices.flatMap(i=>i.credits).find(r=>r.id===id)
    if(!credit?.canVerify)return '这笔红冲已办理或无权核对。'
    if(action==='redApprove' && [credit.review,credit.replacementReview].some(r=>r?.state==='running'))
      return '原件正在识别，请返回详情刷新。'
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
    case 'invoice':case 'red':{
      const doc={...input,invoiceNo:f.invoiceNo.trim(),amountCents:toCents(f.amount)!,uploadId:uploads[0]}
      if(action==='invoice'&&!Object.keys(f.shares).length)return {...doc,batchIds:[...f.batchIds]}
      const allocations=f.batchIds.map(batchId=>({batchId,amountCents:toCents(f.shares[batchId])!}))
      return action==='invoice'?{...doc,allocations}:{...doc,allocations,invoiceId:id,
        ...(f.replacement?{replacementNo:f.replacementNo.trim(),replacementUploadId:uploads[1]}:{})}
    }
    case 'redApprove':case 'redDeny':return {...input,creditId:id}
    case 'stockIn':return {...input,batchId:id,stockLines:f.lines.map(line=>({
      name:line.name.trim(),spec:line.spec.trim(),unit:line.unit.trim(),quantityMilli:quantityMilli(line.quantity)!,amountCents:toCents(line.amount)!,
    }))}
    case 'issue':case 'count':return {...input,stockId:id,quantityMilli:quantityMilli(f.quantity)!,...(action==='issue'?{recipientId:f.recipientId}:{})}
    case 'accept':case 'refuse':return {...input,batchId:id}
    case 'verify':case 'deny':return {...input,invoiceId:id}
    case 'claim':return {...input,invoiceId:id,ruleVersion,attachmentIds:uploads,materialCodes:f.extras.map(e=>e.code)}
    default:return input
  }
}
export { purchaseStates, batchStates, invoiceStates }
