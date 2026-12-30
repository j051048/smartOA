import type { AttendanceEntry, LeaveRule } from '../../shared/leave-attendance'
import { workingTime } from '../../shared/leave-attendance.ts'

export const maxMinutes = 366 * 480
export const prettyLimit = (minutes: number | null) => minutes === null ? '不限' : workingTime(minutes)
export const optionalMinutes = (value: number | '' | null) => value === '' ? null : value

export function ruleIssue(rule:LeaveRule) {
  if (rule.limitMinutes !== null && (!Number.isInteger(rule.limitMinutes) || rule.limitMinutes < 0 || rule.limitMinutes > maxMinutes))
    return '年度额度须为 0 至 ' + maxMinutes + ' 分钟的整数。'
  const thresholds = [rule.proofMinutes, rule.leaderMinutes, rule.principalMinutes]
  if (thresholds.some(n=>n !== null && (!Number.isInteger(n) || n < 1 || n > maxMinutes)))
    return '证明与审批门槛须为 1 至 ' + maxMinutes + ' 分钟的整数。'
  if (rule.principalMinutes !== null && (rule.leaderMinutes === null || rule.principalMinutes < rule.leaderMinutes))
    return '校领导审批须先设置分管领导审批，且校领导门槛不得更低。'
  return ''
}
export type Filter = { unit:string; kind:string; query:string; followup:boolean }
export function selectAttendance(rows:AttendanceEntry[], filter:Filter) {
  const query = filter.query.trim().toLowerCase()
  return rows.filter(row => (!filter.unit || row.unitName === filter.unit) &&
    (!filter.kind || row.kind === filter.kind) && (!filter.followup || row.overdue || row.closing) &&
    (!query || [row.name, row.unitName, String(row.userId)].some(label=>label.toLowerCase().includes(query))))
}
export function attendanceTotals(rows:AttendanceEntry[]) {
  const total = { count:0, usedMinutes:0, heldMinutes:0, closedMinutes:0, overdue:0, closing:0 }
  for (const row of rows) {
    total.count += row.count
    total.usedMinutes += row.usedMinutes
    total.heldMinutes += row.heldMinutes
    total.closedMinutes += row.closedMinutes
    total.overdue += row.overdue
    total.closing += row.closing
  }
  return total
}

export function attendanceCsv(rows:AttendanceEntry[], period:string) {
  const header = '统计期间,人员编号,姓名,部门,假别,已批笔数,已批分钟,待批分钟,已销假分钟,到期未报,销假待确认,年度额度分钟,年度已用分钟,年度预占分钟,年度可用分钟,额度来源'
  const cell = (value:string) => '"' + (/^[\s\0]*[=+\-@]/.test(value) ? "'" : '') + value.replaceAll('"','""') + '"'
  return '\ufeff' + [header,...rows.map(r=>[cell(period),r.userId,cell(r.name),cell(r.unitName),cell(r.kind),
    r.count,r.usedMinutes,r.heldMinutes,r.closedMinutes,r.overdue,r.closing,r.limitMinutes ?? '不限',
    r.annualUsedMinutes,r.annualHeldMinutes,r.remainingMinutes ?? '不限',r.custom ? '个人' : '学校'].join(','))].join('\r\n')
}
