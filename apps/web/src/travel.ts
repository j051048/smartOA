import { travelDays, travelTotal, type TravelAction, type TravelDetail, type TravelExpense, type TravelPolicy, type TravelRow } from '../../shared/travel.ts'
import { validDate } from './schedule.ts'
import { formatAmount, parseYuan, type Precheck } from './reimbursement.ts'

export const actionLabel: Record<TravelAction,string> = {
  approve:'审批通过', reject:'退回申请', cancel:'撤销申请', payAdvance:'登记借款支付', claim:'提交差旅报销',
  payBalance:'登记补付', returnMoney:'登记余款归还', confirmRefund:'确认已收款', denyRefund:'退回还款记录',
  post:'确认入账', cancelTrip:'取消出差并还款',
}
export const moneyLabel = { advance:'预借款', supplement:'补付款', refund:'余款归还' }
export const dangerActions:TravelAction[] = ['cancel','cancelTrip','reject','denyRefund']
export const decimal = (n:number) => (n/100).toFixed(2)
export const yuan = (n:number) => '¥ ' + formatAmount(n)
export const amount = (v:string) => parseYuan(v,9)
export function dueAmount(d:TravelRow, action:TravelAction){
  return action==='payAdvance' ? d.advanceCents : action==='payBalance' ? d.supplementCents : action==='returnMoney' ? d.refundCents : 0
}
export function maxAdvance(total:number,policy:TravelPolicy){return Math.floor(total*policy.advancePercent/100)}
export function policyInput(p:TravelPolicy) {
  return { lodging:p.version?decimal(p.lodgingCents):'',meal:p.version?decimal(p.mealCents):'',local:p.version?decimal(p.localCents):'',
    maxDays:p.version?String(p.maxDays):'',percent:p.version?String(p.advancePercent):'', note:'' }
}
export function policyValues(f:ReturnType<typeof policyInput>,version:number):TravelPolicy|string{
  const lodgingCents=amount(f.lodging),mealCents=amount(f.meal),localCents=amount(f.local)
  if(lodgingCents===null||mealCents===null||localCents===null)return '请填写三项金额上限，允许 0，最多保留两位小数。'
  if(!/^\d{1,3}$/.test(f.maxDays)||Number(f.maxDays)<1||Number(f.maxDays)>365)return '最长出差天数应为 1 到 365 的整数。'
  if(!/^\d{1,3}$/.test(f.percent)||Number(f.percent)>100)return '借款比例应为 0 到 100 的整数。'
  if(!f.note.trim())return '请填写发布说明。'
  return {version,lodgingCents,mealCents,localCents,maxDays:Number(f.maxDays),advancePercent:Number(f.percent),note:f.note.trim()}
}

export function application(today:string){
  return {origin:'',destination:'',start:today,end:today,reason:'',total:'',advance:'0',projectCode:''}
}
export function checkApplication(f:ReturnType<typeof application>,p:TravelPolicy,today:string){
  if(!p.version)return '出差标准尚未发布，请先联系财务。'
  if(!f.origin.trim()||!f.destination.trim()||f.origin.trim().toLowerCase()===f.destination.trim().toLowerCase())return '请填不同的出发地与目的地。'
  const days=travelDays(f.start,f.end)
  if(!validDate(f.start)||!validDate(f.end)||!Number.isInteger(days)||f.start<today||days<1||days>p.maxDays)return '请从今天起选择出差日期，含往返日不超过 '+p.maxDays+' 天。'
  if(!f.reason.trim())return '请填写出差事由。'
  const total=amount(f.total),advance=amount(f.advance)
  if(!total||advance===null)return '请填写预计总额和预借款，金额最多保留两位小数，无借款填 0。'
  if(advance>maxAdvance(total,p))return '借款最多可申请 '+yuan(maxAdvance(total,p))+'。'
  return ''
}

export function leg(date:string,from:string,to:string){
  return {date,from,to,mode:'',fare:''}
}
export function itinerary(d:TravelDetail){
  const e=d.expense
  return {
    lodging:decimal(e?.lodgingCents??0),meal:decimal(e?.mealCents??0),local:decimal(e?.localCents??0),
    legs:e?.legs.map(l=>({date:l.date,from:l.from,to:l.to,mode:l.mode,fare:decimal(l.amountCents)}))
      ?? [leg(d.start,d.origin,d.destination),leg(d.end,d.destination,d.origin)],
  }
}
export type Itinerary = ReturnType<typeof itinerary>
export function caps(d:TravelDetail){
  const days=travelDays(d.start,d.end)
  return {lodging:(days-1)*d.policy.lodgingCents,meal:days*d.policy.mealCents,local:days*d.policy.localCents}
}
export function expenses(f:Itinerary,d:TravelDetail):TravelExpense|string{
  if(f.legs.length<2||f.legs.length>20)return '请填写 2 至 20 段往返行程。'
  const legs:TravelExpense['legs']=[]
  for(const [i,l] of f.legs.entries()){
    const from=l.from.trim(),to=l.to.trim(),mode=l.mode.trim(),date=l.date
    const amountCents=amount(l.fare),part='第 '+(i+1)+' 段'
    if(!from||!to||from.toLowerCase()===to.toLowerCase()||!mode)return part+'请填写出发地、到达地和交通方式。'
    if(!validDate(date)||date<d.start||date>d.end||i>0&&date<legs[i-1].date)return part+'日期需在批准范围内并按时间顺序填写。'
    if(i===0&&(date!==d.start||from.toLowerCase()!==d.origin.toLowerCase()))return '首段须于 '+d.start+' 从'+d.origin+'出发。'
    if(i>0&&from.toLowerCase()!==legs[i-1].to.toLowerCase())return part+'需从上段到达地「'+legs[i-1].to+'」出发。'
    if(amountCents===null)return part+'交通费请填非负金额，最多两位小数。'
    legs.push({date,from,to,mode,amountCents})
  }
  if(!legs.some(l=>l.to.toLowerCase()===d.destination.toLowerCase()))return '行程未到达批准的目的地「'+d.destination+'」。'
  if(legs.at(-1)?.to.toLowerCase()!==d.origin.toLowerCase()||legs.at(-1)?.date!==d.end)return '末段须于 '+d.end+' 返回'+d.origin+'。'
  const limits=caps(d),lodgingCents=amount(f.lodging),mealCents=amount(f.meal),localCents=amount(f.local)
  if(lodgingCents===null||mealCents===null||localCents===null)return '住宿、伙食和市内交通费请填非负金额，无费用填 0。'
  if(lodgingCents>limits.lodging)return '住宿费超过 '+yuan(limits.lodging)+' 的上限。'
  if(mealCents>limits.meal)return '伙食费超过 '+yuan(limits.meal)+' 的上限。'
  if(localCents>limits.local)return '市内交通费超过 '+yuan(limits.local)+' 的上限。'
  const e={legs,lodgingCents,mealCents,localCents}
  if(!travelTotal(e)||travelTotal(e)>d.amountCents)return '报销金额应大于零且不得超过批准额度 '+yuan(d.amountCents)+'。'
  return e
}
export function materialCheck(total:number,p:Precheck|undefined,codes:string[]){
  if(!p||p.amountCents!==total||p.category!=='travel')return '请等待材料清单更新。'
  if(p.formal&&!p.confirmed)return '本档差旅材料制度尚未核定，请联系财务。'
  if(codes.length>8||codes.some(code=>!p.requirements.some(r=>r.code===code)))return '材料清单已变化，请调整材料类型或移除不适用的材料。'
  for(const r of p.requirements){
    const count=codes.filter(code=>code===r.code).length
    if(count<r.min)return '还需上传 '+(r.min-count)+' 份'+r.label+'。'
    if(count>r.max)return r.label+'最多 '+r.max+' 份。'
  }
  return ''
}
export function settlement(total:number,paid:number){
  const offset=Math.min(paid,total)
  return {offset,supplement:total-offset,refund:paid-offset}
}
export function checkMoney(f:{date:string;reference:string;sum:string},due:number,today:string) {
  if(!validDate(f.date)||f.date>today)return '请填写不晚于今天的实际交易日期。'
  if(amount(f.sum)!==due)return '实付金额应与待办理金额 '+yuan(due)+' 完全一致。'
  if(!/^[0-9a-zA-Z_./-]{6,64}$/.test(f.reference.trim()))return '银行流水号需为 6 至 64 位数字、字母或 - _ . /。'
  return ''
}
