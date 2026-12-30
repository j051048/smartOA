import { formatCents, parseCents, type PrecheckResult } from './domain.ts'
import { materialIssue, type Attachment } from './office.ts'
import { validDay } from './workbench.ts'
import { travelDays, travelTotal, type TravelExpense, type TravelPolicy, type TravelRow } from '../../shared/travel.ts'

export type PhoneAction = 'claim' | 'cancel' | 'cancelTrip' | 'returnMoney'
export type TravelInput = { version: number; note: string } & (
  | { action: 'cancel' | 'cancelTrip' }
  | { action: 'returnMoney'; date: string; amountCents: number; reference: string; uploadId: number }
  | ({ action: 'claim'; ruleVersion: number; attachmentIds: number[]; materialCodes: string[] } & TravelExpense)
)
export type Journey = Pick<TravelRow, 'origin'|'destination'|'start'|'end'>
export type PlanForm = Journey & { amount: string; advance: string; reason: string }
export type LegForm = { date: string; from: string; to: string; mode: string; fare: string }
export type ExpenseForm = { legs: LegForm[]; lodging: string; meal: string; local: string }

export function optionalAmount(raw: string) {
  const value = raw.trim()
  return !value || /^0{1,9}(?:\.0{1,2})?$/.test(value) ? 0 : parseCents(value)
}
export function advanceLimit(policy: TravelPolicy, cents: number) {
  return Math.floor(cents * policy.advancePercent / 100)
}
export function planIssue(f: PlanForm, p: TravelPolicy, today: string) {
  if (!p.version) return '学校尚未发布差旅标准，请联系财务。'
  if (!f.origin.trim() || !f.destination.trim()) return '请填写出发地和目的地。'
  if (f.origin.trim().toLowerCase() === f.destination.trim().toLowerCase()) return '出发地和目的地不能相同。'
  if (!validDay(f.start) || !validDay(f.end) || f.start < today || f.end < f.start)
    return '请从今天起选择有效的出发和返程日期。'
  if (travelDays(f.start, f.end) > p.maxDays) return '单次出差不能超过 ' + p.maxDays + ' 天。'
  if (!f.reason.trim()) return '请填写出差事由。'
  const amount = parseCents(f.amount)
  if (!amount) return '请输入预计总额，最多两位小数。'
  const advance = optionalAmount(f.advance)
  if (advance == null) return '借款金额应为非负数，最多两位小数。'
  if (advance > advanceLimit(p, amount)) return '本次最多可借 ¥' + formatCents(advanceLimit(p, amount)) + '。'
  return ''
}

const yuan = (n: number) => n ? formatCents(n).replace(/,/g, '') : ''
export function expenseForm(t: Journey, previous: TravelExpense | null): ExpenseForm {
  return previous ? {
    legs: previous.legs.map(l => ({ date:l.date, from:l.from, to:l.to, mode:l.mode, fare:yuan(l.amountCents) || '0' })),
    lodging:yuan(previous.lodgingCents), meal:yuan(previous.mealCents), local:yuan(previous.localCents),
  } : {
    legs: [
      {date:t.start,from:t.origin,to:t.destination,mode:'',fare:''},
      {date:t.end,from:t.destination,to:t.origin,mode:'',fare:''},
    ], lodging:'', meal:'', local:'',
  }
}
export function limits(t: Journey, p: TravelPolicy) {
  const days = travelDays(t.start,t.end)
  return { days, lodging: (days-1)*p.lodgingCents, meal:days*p.mealCents, local:days*p.localCents }
}
export function expenseData(f: ExpenseForm): TravelExpense | undefined {
  const lodgingCents=optionalAmount(f.lodging),mealCents=optionalAmount(f.meal),localCents=optionalAmount(f.local)
  if (lodgingCents==null || mealCents==null || localCents==null) return
  const legs: TravelExpense['legs']=[]
  for (const leg of f.legs) {
    const amountCents=optionalAmount(leg.fare)
    if (amountCents==null) return
    legs.push({ date:leg.date,from:leg.from.trim(),to:leg.to.trim(),mode:leg.mode.trim(),amountCents })
  }
  return { legs, lodgingCents, mealCents, localCents }
}
type Approved = Journey & Pick<TravelRow,'amountCents'> & { policy: TravelPolicy }
export function expenseIssue(t: Approved, f: ExpenseForm, today: string) {
  if (today < t.end) return '请于返程日当天或之后提交报销。'
  const data=expenseData(f)
  if (!data) return '请填写有效的非负金额，最多两位小数。'
  const { legs }=data
  const same=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase()
  if (legs.length<2 || legs.length>20) return '请填写 2 至 20 段往返行程。'
  for (const [i,l] of legs.entries()) {
    const label='第 '+(i+1)+' 段'
    if (!validDay(l.date) || l.date<t.start || l.date>t.end || (i>0 && l.date<legs[i-1].date))
      return label+'日期须在批准日期内，并按先后顺序填写。'
    if (!l.from || !l.to || same(l.from,l.to)) return label+'请核对出发地和到达地。'
    if (i>0 && !same(l.from,legs[i-1].to)) return label+'须从上一站「'+legs[i-1].to+'」出发。'
    if (!l.mode) return label+'请填写交通方式。'
    if (!f.legs[i].fare.trim()) return label+'请填写票价，免费请输入 0。'
  }
  if (!same(legs[0].from,t.origin) || legs[0].date!==t.start || !same(legs[legs.length-1].to,t.origin) || legs[legs.length-1].date!==t.end)
    return '请按批准的出发地和起止日期填写往返行程。'
  if (!legs.some(l=>same(l.to,t.destination))) return '行程须经过批准的目的地「'+t.destination+'」。'
  const cap=limits(t,t.policy)
  if (data.lodgingCents>cap.lodging) return '住宿费上限为 ¥'+formatCents(cap.lodging)+'。'
  if (data.mealCents>cap.meal) return '伙食费上限为 ¥'+formatCents(cap.meal)+'。'
  if (data.localCents>cap.local) return '市内交通费上限为 ¥'+formatCents(cap.local)+'。'
  const total=travelTotal(data)
  if (!total) return '报销总额须大于零。'
  if (total>t.amountCents) return '报销金额超过已审批额度 ¥'+formatCents(total-t.amountCents)+'，请核对。'
  return ''
}
export function proofIssue(total:number, rules: PrecheckResult|undefined, files:Attachment[]){
  if (!rules || rules.category!=='travel' || rules.amountCents!==total) return '请按报销金额刷新材料清单。'
  if (rules.formal && !rules.confirmed) return '本金额档材料制度尚未核定，请联系财务。'
  // Legacy canSubmit describes precheck alone; the published band and attached proofs gate submission.
  if (files.length>8 || new Set(files.map(f=>f.id)).size!==files.length) return '请提供不超过 8 份的不同材料。'
  return materialIssue(files,rules.requirements)
}
export function projectedOffset(claim:number, paid:number){
  return { offset:Math.min(claim,paid), supplement:Math.max(0,claim-paid), refund:Math.max(0,paid-claim) }
}
export function refundIssue(date:string,today:string,ref:string,files:Attachment[]){
  if (!validDay(date) || date>today) return '请选择实际归还日期，不能晚于今天。'
  if (!/^[0-9A-Za-z_.\/-]{6,64}$/.test(ref.trim())) return '请填写 6 至 64 位银行流水号，可用字母、数字和 -、_、.、/。'
  if (files.length!==1) return '请上传一份真实还款回单。'
  return ''
}
