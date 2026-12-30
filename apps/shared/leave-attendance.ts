export type AttendanceKind = '事假'|'病假'|'其他'|'年假'|'调休'
export const attendanceKinds = ['事假','病假','其他','年假','调休'] as const
export const leaveStages: Record<number,string> = {1:'部门负责人',3:'分管领导',4:'校领导'}
export interface LeaveFile {id:number;name:string;size:number}
export interface LeaveRoute {stage:number;name:string}
export interface LeaveBalance {
  year:number; limitMinutes:number|null; heldMinutes:number; usedMinutes:number
  remainingMinutes:number|null; requestedMinutes:number
}
export interface LeaveEstimate {
  workMinutes:number; workDays:number; skippedDays:number; proofRequired:boolean
  stages:number[]; balances:LeaveBalance[]; issue:string; policyVersion:number
}
export interface LeaveRule {
  kind:AttendanceKind; limitMinutes:number|null; proofMinutes:number|null
  leaderMinutes:number|null; principalMinutes:number|null
}
export interface LeaveDay {date:string; working:boolean; name:string}
export interface LeavePolicy {year:number;version:number;rules:LeaveRule[];days:LeaveDay[]}
export interface AttendanceEntry {
  userId:number; name:string; unitName:string; kind:AttendanceKind; count:number
  heldMinutes:number; usedMinutes:number; closedMinutes:number; overdue:number; closing:number
  limitMinutes:number|null; remainingMinutes:number|null; annualHeldMinutes:number; annualUsedMinutes:number
  custom:boolean
}
export interface Attendance {
  year:number; month:number; scope:'school'|'unit'|'self'; entries:AttendanceEntry[]; version:number
}
export function workingTime(minutes:number) {
  const h=Math.floor(minutes/60), m=minutes%60
  return (h?h+'小时':'')+(m?m+'分钟':'') || '0分钟'
}
