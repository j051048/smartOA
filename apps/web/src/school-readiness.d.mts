import type { LicenseView, Grant } from './commercial.ts'

export class ReadinessError extends Error {}
export type DeliveryTarget = {school:string; sequence:number; revision:string; release:string; schema:number; id:string}
export type Dispatch = {
  format:'campus-dispatch-v1'; id:string; schoolCode:string; schoolName:string; month:string; contract:string; serial:string
  action:'install'|'upgrade'|'adopt'; mode:'files_only'|'docker'; target:DeliveryTarget; license:string
}
export type Proof = {
  format:'campus-deployment-v1'; dispatchId:string; sha256:string; mode:Dispatch['mode']; action:Dispatch['action']
  target:DeliveryTarget; backup:string; deployedAt:string
}
export type Plan = Omit<Grant,'version'|'importedAt'> & {baseSerial:''; kind:'plan'}
export type ReadinessApi = (path:string, data?:object)=>Promise<unknown>
export type LicenseStatus = {school:string; month:string; status:'unconfigured'|'expiring'|'active'|'expired'|'future'|'missing'
  valid:boolean; through:string|null; daysLeft:number; firstMissing:string; laterPlan:boolean}
export function licenseStatus(view:LicenseView,school:string,now?:Date):LicenseStatus
export function checkOnboarding(report:unknown,schoolName:string):void
export function beijingMonth(now:Date):string
export function acceptance(options:{
  api:ReadinessApi; school:string; dispatch:Dispatch; proof:Proof; grant:Plan
  apply?:boolean; confirm?:string; isolated?:boolean; clock?:()=>Date; expectedImported?:boolean
  compareVersions:(api:unknown,web:unknown)=>{version:string; revision:string}
}):Promise<{result:'preview'; imported:boolean}|{result:'accepted'|'rehearsed'; license:LicenseStatus; receipt:object}>
