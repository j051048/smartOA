export type Tone = 'red' | 'amber' | 'green' | 'gray'
export type Light = { key: 'joint' | 'contract' | 'voucher' | 'clearance'; title: string; text: string; tone: Tone }
export type BriefLine = {
  name: string; quantity: string | null; unitPriceCents: number | null; amountCents: number | null
  page: number; line: number; box: number[]
}
export type BriefReceipt = { id: number; name: string; pages: number; lines: BriefLine[] }
export interface Brief {
  id: number; revision: number; waiting: boolean; late: boolean; formal: boolean; pendingChecks: number
  materialGaps: number; discrepancies: number; needsVerification: boolean
  contracts: number; high: number; medium: number; manual: number; contractsPending: number
  receipts: number; pendingReceipts: number; incompleteReceipts: number; overLimit: number; thresholdCents: number
  thresholdBasis: 'unit_price' | 'line_amount'; receiptPages: BriefReceipt[]
}
type Policy = Pick<Brief,'thresholdBasis'|'thresholdCents'>
type Amounts = Pick<BriefLine,'unitPriceCents'|'amountCents'>
export const phrases = ['情况属实，同意', '同意报销', '请补充发票明细', '请补传签收单', '请核实合同条款']
export const basisLabel = (p: Policy) => p.thresholdBasis === 'line_amount' ? '行合计' : '单价'
export const money = (cents: number | null) => cents == null ? '待核对' : '¥' + (cents / 100).toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ',')
export const measured = (line: Amounts, p: Policy) => p.thresholdBasis === 'line_amount' ? line.amountCents : line.unitPriceCents
export function lineAlert(line: Amounts, policy: Policy) {
  const n = measured(line,policy)
  return n != null && n >= policy.thresholdCents
}
export function rowTitle(row: BriefLine, policy: Policy) {
  return row.name + ' · ' + basisLabel(policy) + ' ' + money(measured(row,policy))
}
export function voucherBanner(lines: readonly Amounts[], policy: Policy) {
  const count = lines.filter(l => lineAlert(l, policy)).length
  const missing = !lines.length || lines.some(l => measured(l,policy) == null)
  const conclusion = count ? count + ' 项预警' : missing ? '明细待人工核对' : '明细未达预警线'
  return conclusion + ' · ' + basisLabel(policy) + ' ≥ ' + money(policy.thresholdCents) + (count && missing ? ' · 有缺失值' : '')
}
type Risk = { level: string; title: string }
export function contractBanner(items: readonly Risk[], reviewed = false) {
  const risks = items.filter(f => f.level === 'high' || f.level === 'medium')
  const top = risks.find(f => f.level === 'high') || risks[0]
  const manual = items.some(f => f.level === 'manual')
  if (!top) return !items.length || manual
    ? { tone:'manual', text:reviewed ? '初筛未判定 · 财务已复核' : '待人工核对 · 请查阅合同原件' }
    : { tone:'low', text:reviewed ? '初筛低风险 · 财务已复核' : '低风险 · 未发现中高风险条款' }
  const risk = (top.level === 'high' ? '高风险' : '中风险') + ' · ' + risks.length + ' 项提示 · ' + top.title
  return { tone:top.level, text:reviewed
    ? '初筛' + risk + (manual ? ' · 另有未判定项' : '') + ' · 财务已复核'
    : risk + (manual ? ' · 另有待核项' : '') }
}

// A light describes evidence, never permission to approve. Unknown or incomplete evidence stays visible.
export function signals(b: Brief): Light[] {
  const lights: Light[] = []
  const add = (key: Light['key'], title: string, tone: Tone, text: string) => lights.push({ key,title,tone,text })
  const busy = b.waiting
  if (b.materialGaps) add('joint','材料','red','缺少 ' + b.materialGaps + ' 份')
  else if (b.discrepancies) add('joint','材料','red','存在差异，需核实')
  else if (busy) add('joint','材料','gray','识别中')
  else if (b.needsVerification) add('joint','材料','amber','已交齐，需核对')
  else add('joint','材料','green','已交齐')
  // Initial findings remain part of the evidence even after finance has reviewed the document.
  const pending = b.contractsPending ? ' · 待核 ' + b.contractsPending + ' 份' : ' · 已复核'
  if (!b.contracts) add('contract','合同','gray','无申报合同')
  else if (b.high || b.medium) add('contract','合同',b.high ? 'red' : 'amber',
    '初筛' + [b.high ? '高风险 ' + b.high : '',b.medium ? '中风险 ' + b.medium : ''].filter(Boolean).join(' / ') + pending)
  else if (b.manual || b.contractsPending || busy)
    add('contract','合同',busy ? 'gray' : 'amber',(busy ? '识别中' : b.manual ? '初筛未判定' : '初筛低风险') + pending)
  else add('contract','合同','green','低风险 · 已复核')
  if (b.overLimit) add('voucher','签收','red',b.overLimit + ' 项达到预警线' + (b.incompleteReceipts ? ' · 有缺项' : ''))
  else if (!b.receipts) add('voucher','签收','gray',busy ? '识别中' : '无签收单')
  else if (busy || b.incompleteReceipts || b.pendingReceipts)
    add('voucher','签收',busy || b.incompleteReceipts ? 'gray' : 'amber',busy ? '识别中' : b.incompleteReceipts ? '明细不全，查原件' : '未达预警线 · 待核 ' + b.pendingReceipts + ' 份')
  else add('voucher','签收',b.formal ? 'green' : 'gray',b.receipts + ' 份未达预警线')
  if (b.late) add('clearance','财务','red','新结果待跟进')
  else if (b.pendingChecks) add('clearance','财务','amber',b.pendingChecks + ' 项待处置')
  else if (busy || b.contractsPending) add('clearance','财务','gray',busy ? '待识别' : '合同待复核')
  else if (!b.formal) add('clearance','财务','gray','按原制度核对')
  else add('clearance','财务','green','无待处置项')
  const rank = { red:0, amber:1, gray:2, green:3 }
  return lights.sort((a,b) => rank[a.tone] - rank[b.tone])
}

export const lateNotice = '二审后有新的识别结果，请当前财务负责人完成跟进后刷新，也可退回补件。'
export function canConfirmLowRisk(item:{level:string}, entry?:{decision:string;note:string}) {
  return item.level === 'low' && !!entry && !entry.decision && !entry.note.trim()
}
export function quickEligible(b: Brief) {
  return b.formal && !b.waiting && !b.late && !b.pendingChecks && !b.materialGaps && !b.discrepancies &&
    !b.needsVerification && !b.high && !b.medium && !b.manual && !b.contractsPending && !b.pendingReceipts && !b.incompleteReceipts && !b.overLimit
}

export function lastOpinion<T extends { revision:number; stage:number; opinion:string; actorName:string; decidedAt?:string }>(
  claim: { records:T[]; revision:number }) {
  return claim.records.filter(r => r.revision === claim.revision).reverse().sort((a,b) =>
    b.stage - a.stage || Date.parse(b.decidedAt || '') - Date.parse(a.decidedAt || ''))[0]
}
