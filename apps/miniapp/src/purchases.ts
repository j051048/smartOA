import type { PurchaseAction, PurchaseBatch, PurchaseInvoice } from '../../shared/purchases'
import type { Requirement } from './domain'
import { formatCents, parseCents } from './domain.ts'

export const actionLabels:Record<PurchaseAction,string> = {
  approve:'同意采购', reject:'退回申请', cancel:'撤销申请', contract:'上传合同', pass:'合同通过',
  return:'退回合同', deliver:'登记到货', accept:'确认验收', refuse:'退回到货',
  invoice:'发票对账', verify:'核对通过', deny:'退回发票', claim:'提交报账', close:'结清采购',
  red:'登记红冲', redApprove:'确认红冲', redDeny:'退回红冲',
  stockIn:'物资入库', issue:'领用出库', count:'库存盘点',
}
export const primaryActions:PurchaseAction[] = ['approve','reject','contract','pass','return','deliver','invoice','close','cancel']

export function remaining(batch:PurchaseBatch) {
  if (batch.state==='pending' || batch.state==='returned' || batch.state==='settled') return 0
  return batch.availableCents ?? (batch.state==='accepted' && batch.invoiceId == null ? batch.amountCents : 0)
}
export function eligibleBatches(batches:PurchaseBatch[]) {
  return batches.filter(b => remaining(b)>0)
}

export function batchSum(batches:PurchaseBatch[], ids:number[]) {
  return eligibleBatches(batches).reduce((sum,b) => sum + (ids.includes(b.id) ? remaining(b) : 0),0)
}
export function billable(batches:PurchaseBatch[], original?:PurchaseInvoice) {
  if (!original) return eligibleBatches(batches).map(b => ({ ...b, limit:remaining(b) }))
  return batches.map(b => ({ ...b, limit:original.allocations.find(a=>a.batchId===b.id)?.amountCents ?? 0 }))
    .filter(b => b.limit>0)
}
export function invoiceIssue(no:string, cents:number, ids:number[], batches:PurchaseBatch[],
                             amounts?: Record<number,string>, original?:PurchaseInvoice) {
  if (!/^(?:\d{8}|\d{20})$/.test(no.trim())) return '请填写 8 位或 20 位数字发票号码。'
  if (original?.invoiceNo===no.trim()) return '红字发票号码不能与原发票相同。'
  if (!ids.length || ids.length>6) return '请勾选 1 至 6 个批次。'
  const available = billable(batches,original)
  if (new Set(ids).size !== ids.length || ids.some(id => !available.some(b => b.id === id))) return '包含重复或不可用的批次，请重新选择。'
  let total=0
  for (const b of available.filter(b=>ids.includes(b.id))) {
    const value=amounts ? parseCents(amounts[b.id] || '') : b.limit
    if (!value || value>b.limit) return b.batchNo+' 的分摊金额须大于 0 且不超过 ¥'+formatCents(b.limit)+'。'
    total+=value
  }
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents !== total) return '发票价税合计应与所选批次分摊合计一致。'
  return ''
}

// 服务器按制度自动带入已有凭证。仅将未满足的份数留给手动补充，不能另加发票。
export function extraRules(rules:Requirement[], invoice:PurchaseInvoice) {
  const present=(code:string) => rules.some(r => r.code===code)
  const auto:Record<string,number> = {
    invoice:1, contract:1, receipt:invoice.batchIds.length,
    voucher:(present('invoice')?0:1)+(present('receipt')?0:invoice.batchIds.length),
  }
  return rules.filter(r=>r.code!=='invoice').map(r=>({
    ...r,min:Math.max(0,r.min-(auto[r.code]||0)),max:r.max-(auto[r.code]||0),
  })).filter(r=>r.max>0)
}
export function fileSpace(rules:Requirement[],invoice:PurchaseInvoice) {
  const has=(code:string)=>rules.some(r=>r.code===code)
  return 8-1-Number(has('contract'))-(has('receipt')||has('voucher')?invoice.batchIds.length:0)
}
