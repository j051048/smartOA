// Calendar months and dates use Asia/Shanghai. All point values are nonnegative integers.
export type AgentCode = 'guide' | 'invoice' | 'receipt' | 'contract'
export type AgentDimension = 'unit' | 'user' | 'agent'
export interface AgentInfo {code:AgentCode; name:string; description:string; price:number; enabled:boolean; allowed:boolean}
export interface AgentWallet {month:string; quota:number; bonus:number; charged:number; refunded:number; balance:number}
export interface AgentCenter {today:string; wallet:AgentWallet|null; agents:AgentInfo[]; canManage:boolean; canReport:boolean}
export interface AgentCall {
  id:number; agent:AgentCode; name:string; userId:number; person:string; unitId:number; unit:string
  state:'running'|'success'|'refunded'; charged:number; refunded:number; createdAt:string; finishedAt:string
}
export interface AgentRun {call:AgentCall; wallet:AgentWallet; lines:string[]; error:string; uploadId:number|null}
export interface AgentInput {requestId:string; agent:AgentCode; price:number; text?:string; uploadId?:number}
export interface AgentTotals {calls:number; success:number; running:number; charged:number; refunded:number; net:number}
export interface AgentGroup extends AgentTotals {key:string; label:string}
export interface AgentUsage {from:string; to:string; group:AgentDimension; totals:AgentTotals; groups:AgentGroup[]; page:number; total:number; rows:AgentCall[]; daily?: {date:string; calls:number; net:number}[]}
export interface AgentMember {id:number; name:string; username:string; unitId:number; unit:string; roles:string[]; wallet:AgentWallet}
export interface AgentQuota {scope:'role'|'unit'|'user'; key:string; label:string; points:number}
export interface AgentAdmin {
  today:string; version:number; defaultQuota:number; agents:AgentInfo[]; people:AgentMember[]; quotas:AgentQuota[]
  history:{actor:string; summary:string; reason:string; createdAt:string}[]
}
export interface AgentChange {
  version:number; reason:string; action:'default'|'quota'|'remove'|'bonus'|'price'
  scope?:'role'|'unit'|'user'; key?:string; points?:number; userId?:number; agent?:AgentCode; enabled?:boolean
}
// Workbench adds agentWallet:AgentWallet|null. Only staff with teacher permission may call document agents.
// GET /agents -> AgentCenter. POST /agents/runs AgentInput -> AgentRun, GET /agents/runs/{id} -> AgentRun.
// guide: text e.g. 采购实验用品 1260 元. Others: uploadId from attachments. price from AgentInfo, requestId /^[A-Za-z0-9_-]{12,64}$/.
// GET /agents/usage?from=YYYY-MM-DD&to=...&group=unit|user|agent&key=...&page=1 -> AgentUsage
// params optional (month to date, agent, no key, 1). <= 366 days. key filters rows only (20/page). scope personal unless super_admin or school_leader. mine=true forces personal.
// GET /admin/agents -> AgentAdmin. POST /admin/agents AgentChange -> AgentAdmin. super_admin only.
// default: +points. quota: +scope,key,points. remove: +scope,key. bonus: +userId,points. price: +agent,points,enabled.
// reason required 1..200. points 0..1000000, bonus min 1, price 1..10000. user > unit > highest applicable role > default (100).
