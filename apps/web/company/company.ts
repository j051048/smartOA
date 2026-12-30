import { agentLabels } from '../src/school-billing'
import type { Grant } from '../src/commercial'

export const roles = { ops:'商务运营', finance:'公司财务', support:'交付售后', reviewer:'签发复核', admin:'系统管理员' }
export const actions = {
  school:'新增学校', updateSchool:'编辑学校', contract:'新增合同', follow:'续费跟进', plan:'申请签发套餐',
  order:'导入订单', receive:'确认收款', credit:'申请签发充值', statement:'核对账单',
  delivery:'手工登记版本', ticket:'新建工单', progress:'处理工单',
  dispatch:'生成交付单',acceptDispatch:'核对回执',cancelDispatch:'取消交付单',serviceDispatch:'转售后工单'
}
export const rates = {guide:agentLabels.guide, invoice:agentLabels.invoice, receipt:agentLabels.receipt,
  contractPrice:agentLabels.contract, inputPrice:'百万输入 Token', outputPrice:'百万输出 Token'}
export const progressLabels = {open:'待处理', working:'处理中', closed:'已关闭'}
export const customerLabels = {...progressLabels,resolved:'待校方确认'}
export const deliveryLabels = {install:'安装',adopt:'接管',upgrade:'升级',rollback:'回退'}
export const contractLabels = {active:'履约中',upcoming:'待生效',expired:'已到期'}
export const stateLabels = {pending:'待核收',paid:'待签发',issued:'已签发'}
export type Action = keyof typeof actions
export type Role = keyof typeof roles
export type RecordTab = 'staff'|'reviews'|'reminders'|'schools'|'contracts'|'orders'|'licenses'|'statements'|'deliveries'|'tickets'|'audit'

type RecordBase = {schoolCode:string;createdAt:string}
export type School = RecordBase & {name:string;contact:string;phone:string;owner:string;note:string;enabled:boolean;version:number}
export type Contract = RecordBase & Record<keyof typeof rates,number> & {
  contract:string;fromMonth:string;toMonth:string;amountCents:number;plan:string;priceVersion:string;
  amount:number;status:keyof typeof contractLabels;daysLeft:number
}
export type Renewal = Contract & {followNote:string;followAt:string}
export type License = RecordBase & Pick<Grant,'kind'|'serial'|'month'|'contract'|'plan'|'amount'|'amountCents'|'paymentRef'|'orderNo'>
type ImportOrder = Pick<Grant,'schoolCode'|'month'|'serial'|'orderNo'|'amount'|'amountCents'>
export type Order = RecordBase & ImportOrder & {needsConfirmation?:boolean;state:keyof typeof stateLabels;paymentRef:string;note:string}
export type Statement = RecordBase & {month:string;sha256:string;versions:number;gatewayStatus?:'matched'|'mismatch'|'legacy';totals:{settled:string;available:string;calls:number;success:number}}
export type Delivery = RecordBase & {action:keyof typeof deliveryLabels;release:string;revision:string;schema:number;sequence:number;backup:string;note:string}
export type Target = Pick<Delivery,'release'|'revision'|'sequence'|'schema'> & {school:string;id:string}
export type Build = Target & {result:'verified'|'signed'}
export const modes={files_only:'离线演练',docker:'正式交付'}
export const dispatchLabels={pending:'待回执',accepted:'已验收',cancelled:'已取消',expired:'已过期'}
export type DispatchOrder = RecordBase & {
  id:string;action:Exclude<Delivery['action'],'rollback'>;mode:keyof typeof modes;target:Target
  serial:string;month:string;sha256:string;state:keyof typeof dispatchLabels;finishedAt:string
  note:string;backup:string;receiptHash:string;ticket:number
}
export const rolloutLabels={unsigned:'待签约',upcoming:'合同待生效',expired:'合同已到期',missing:'本月待签发',ready:'本月已签发'}
export type Rollout = {
  schoolCode:string;contract:string;fromMonth:string;toMonth:string;serial:string;nextSerial:string;hasNext:boolean
  daysLeft:number;status:keyof typeof rolloutLabels;sequence:number;release:string;drillSequence:number;openTickets:number
}
export type Ticket = RecordBase & {title:string;owner:string;priority:'high'|'normal';note:string;id:number;
  state:keyof typeof progressLabels;updatedAt:string;customer?:boolean;customerState?:keyof typeof customerLabels;
  history:Array<{role:Role;note:string;state:keyof typeof progressLabels;createdAt:string}>}
export type Tab = RecordTab|'home'|'income'|'dispatch'|'gateway'|'remote'|'service'|'business'
export const reviewLabels={pending:'待复核',approved:'已签发',rejected:'已驳回',expired:'已过期'}
export type Review = RecordBase & Pick<License,'schoolCode'|'month'|'contract'|'plan'|'kind'|'orderNo'|'amount'|'amountCents'|'paymentRef'|'serial'> & {
  id:number;priceVersion:string;applicant:string;username:string;state:keyof typeof reviewLabels;reviewer:string;reviewedAt:string;note:string
}
export type RenewalAlert = RecordBase & {id:number;contract:string;toMonth:string;daysLeft:number;stage:string;read:boolean}
export type Income = {schoolCode:string;month:string;contractCents:number;receivedCents:number;pendingCents:number;unissuedCents:number;receivedCount:number}
export type PersonalAction = {action:'staff';staff?:Employee} | {action:'review';review:Review} | {action:'password'}
export type Employee = {username:string;name:string;role:Role;enabled:boolean;version:number;allSchools:boolean;schoolCodes:string[];mustChange:boolean;factor?:'pending'|'issued'|'bound'}
type Event = RecordBase & {username:string;name:string;action:string;role:Role;detail:string}
export type View = {me:Employee;staff:Employee[];reviews:Review[];alerts:RenewalAlert[];income:Income[];csrf:string;role:Role;demo?:boolean;expiresAt?:number;currentMonth:string;today:string;schools:School[];contracts:Contract[];renewals:Renewal[];
  packages?:boolean;rollout:Rollout[];dispatches:DispatchOrder[];licenses:License[];orders:Order[];statements:Statement[];deliveries:Delivery[];tickets:Ticket[];audit:Event[]}
export type Draft = {action:Action;schoolCode?:string;school?:School;contract?:Contract;follow?:Renewal;order?:Order;ticket?:Ticket;
  dispatch?:DispatchOrder;mode?:keyof typeof modes;month?:string}
export class LoginRequired extends Error {}

export function pendingReview(v:View,schoolCode:string,month:string,orderNo=''){
  return v.reviews.find(r=>r.state==='pending'&&r.schoolCode===schoolCode&&r.month===month&&(r.orderNo||'')===orderNo)
}
export function pendingOrders(v:View) {
  const enabled=new Set(v.schools.filter(s=>s.enabled).map(s=>s.schoolCode))
  return v.orders.filter(o=>o.month===v.currentMonth&&enabled.has(o.schoolCode)&&(v.role==='finance'?o.state==='pending'||o.needsConfirmation:
    o.state==='paid'&&!o.needsConfirmation&&!pendingReview(v,o.schoolCode,o.month,o.orderNo)))
}

export async function request<T>(path:string, data?:object, csrf?:string):Promise<T> {
  let response
  try {
    response = await fetch('/ops/'+path, {
      credentials:'same-origin',cache:'no-store',mode:'same-origin',redirect:'error',
      signal:AbortSignal.timeout(path==='package'?570000:path.startsWith('statement')?120000:30000),
      method:data===undefined?'GET':'POST',
      headers:{'Content-Type':'application/json',...(csrf?{'X-CSRF-Token':csrf}:{})},
      body:data instanceof Blob ? data : JSON.stringify(data)
    })
  } catch {throw Error('连接中断，请先刷新核对状态，再决定是否重试。')}
  if(!response.ok) {
    const message=(await response.json().catch(()=>undefined))?.error
    if(response.status===401)throw new LoginRequired(message||'请重新登录。')
    throw Error(message||'操作未完成，请刷新核对状态。')
  }
  if(path==='logout')return undefined as T
  return response.json()
}
export function reason(e:unknown){return e instanceof Error?e.message:'操作未完成，请稍后再试。'}
export function stamp(iso:string) {
  if(!iso)return '—'
  const d = Date.parse(iso)
  return Number.isNaN(d)?'—':new Date(d+28800000).toISOString().slice(0,16).replace('T',' ')
}
export function money(cents:number){
  return '¥'+(cents/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})
}
export function cents(text:string) {
  if(!/^(0|[1-9]\d{0,10})(\.\d{1,2})?$/.test(text))throw Error('请以元填写正数金额，最多两位小数。')
  const [whole,part='']=text.split('.')
  const value=Number(whole)*100+Number(part.padEnd(2,'0'))
  if(!value||value>1e12)throw Error('请输入有效金额。')
  return value
}
export function nextMonth(month:string,n=1) {
  const d = new Date(month+'-01T00:00:00Z')
  d.setUTCMonth(d.getUTCMonth()+n)
  return d.toISOString().slice(0,7)
}
export async function readOrder(file:File):Promise<ImportOrder>{
  if(!file.size||file.size>16384) throw Error('请选择学校导出的充值订单，文件上限 16 KiB。')
  const order=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()))
  if(Object.keys(order).sort().join()!=='amount,amountCents,month,orderNo,schoolCode,serial'||
    ![order.serial,order.orderNo].every(k=>typeof k==='string'&&/^[a-zA-Z0-9_-]{3,64}$/.test(k))||
    ![order.amount,order.amountCents].every(n=>Number.isSafeInteger(n)&&n>0&&n<=1e8)||
    typeof order.month!=='string'||typeof order.schoolCode!=='string')throw Error('请使用学校导出的六字段订单。')
  return order
}
