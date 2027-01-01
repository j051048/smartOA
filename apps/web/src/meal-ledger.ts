import { mealNames,mealPostNames,type MealBoard,type MealLedger,type MealRotation,type MealShift } from '../../shared/meals.ts'
import { caseLabel,eligible,scheduledLabel } from './meal-ui.ts'
import { shiftDay, validDate, weekday } from './schedule.ts'

export function rotationDates(plan:MealRotation) {
  const {start,end,weekdays}=plan
  if(!validDate(start)||!validDate(end)||end<start||end>shiftDay(start,30)) return []
  const dates:string[]=[]
  for(let date=start;date<=end;date=shiftDay(date,1)) if(weekdays.includes(weekday(date)+1)) dates.push(date)
  return dates
}
export function rotationIssue(board:MealBoard, plan:MealRotation) {
  if(!board.halls.some(h=>h.id===plan.hallId && h.canPlan))return '请先选择有权排班的食堂。'
  if(!validDate(plan.start)||!validDate(plan.end)||plan.start<board.today||plan.end>shiftDay(board.today,365)||
    plan.start>plan.end||plan.end>shiftDay(plan.start,30)) return '请在今日至未来 365 天内选择日期，起止合计最多 31 天。'
  if(!rotationDates(plan).length||!plan.meals.length)return '请至少选中一个实际开餐日和一个餐次。'
  if(!Number.isInteger(plan.leaders)||plan.leaders<1||plan.leaders>5||!Number.isInteger(plan.teachers)||plan.teachers<0||plan.teachers>5)
    return '每餐须配置 1 至 5 名学校负责人、0 至 5 名轮值教师。'
  const ids=[...plan.leaderIds,...plan.teacherIds]
  if(new Set(ids).size!==ids.length)return '同一人不能同时担任两个岗位或重复加入名单。'
  if(plan.leaderIds.length>100 || plan.teacherIds.length>100)return '每个岗位最多添加 100 名候选人。'
  if(!plan.teachers && plan.teacherIds.length)return '不安排教师时请清空教师名单。'
  const people=new Map(board.people.map(p=>[p.id,p]))
  for (const [post,list] of [['leader',plan.leaderIds],['teacher',plan.teacherIds]] as const) {
    if(list.some(id=>!people.has(id)||!eligible(people.get(id)!,post)))return '名单中有人员不具备当前岗位资格，请重新选择。'
  }
  return ''
}
export function mealLabel(shift:MealShift,today:string){
  if(shift.state==='scheduled') {
    if(shift.conflict)return '需换班'
    if(shift.overdue)return '逾时待交'
    if(shift.date===today)return '待填报'
  }
  if(shift.state==='abnormal')return '已报异常'
  return scheduledLabel(shift)
}
export const ledgerLabels={
  services:'已发布餐次',covered:'排齐餐次',vacancies:'缺岗人次',planned:'排班数',due:'到期应交',
  submitted:'已交记录',onTime:'按时提交',missed:'未填报',overdue:'逾时待交',abnormal:'异常数',
  closed:'已办结',changes:'换班次数',reminders:'催办次数',
}
export function ledgerMetrics(data:MealLedger){
  return (Object.keys(ledgerLabels) as (keyof typeof ledgerLabels)[])
    .filter(k=>data.hallId || !['services','covered','vacancies'].includes(k))
    .map(k=>({key:k,label:ledgerLabels[k],count:data.summary[k]}))
}
export function coverageNote(data:MealLedger) {
  if(!data.hallId)return ''
  if(!data.requirements.length)return '本月尚未发布开餐要求，暂无法判断是否缺岗。请核对供餐计划。'
  const key=(item:{date:string;meal:string})=>item.date+' '+item.meal
  const requirements=new Set(data.requirements.map(key))
  const pending=new Set(data.shifts.filter(s=>s.state!=='cancelled' && !requirements.has(key(s))).map(key))
  return pending.size?'另有 '+pending.size+' 个餐次已有排班但未发布开餐要求，未计入缺岗检查。':''
}
export function submittedTime(s:MealShift) {
  return s.submittedAt ? new Date(Date.parse(s.submittedAt)+8*3600000).toISOString().slice(0,19).replace('T',' ') : ''
}
function csvCell(value:string|number){
  const plain=String(value).replace(/[\r\n\t]/g,' ')
  // Names and hall labels are school input. Quoting alone does not prevent formulas in spreadsheets.
  return '"'+(/^[\s\u0000-\u001f]*[=+@\-＝＋＠－]/u.test(plain)?"'":'')+plain.replaceAll('"','""')+'"'
}
export function ledgerCSV(data:MealLedger,scope:string){
  const metrics=ledgerMetrics(data)
  const rows:(string|number)[][]=[
    ['陪餐月度履职台账',data.month,scope,'日期以北京时间为准',coverageNote(data)],
    metrics.map(m=>m.label),metrics.map(m=>m.count),[],
    ['班次号','日期','餐次','食堂','岗位','陪餐人','班次状态','提交时间','逾时提交','换班次数','提醒次数','工单','整改进度'],
    ...data.shifts.map(s=>[s.id,s.date,mealNames[s.meal],s.hall,mealPostNames[s.post],s.person||'匿名',mealLabel(s,data.today),
      submittedTime(s),s.lateSubmitted?'是':'',s.changes,s.reminders,s.caseNo||'',caseLabel(s)]),
  ]
  if(data.hallId)rows.push([],['日期','餐次','所需负责人','已排负责人','缺负责人','所需教师','已排教师','缺教师','已通知补排'],
    ...data.requirements.map(r=>[r.date,mealNames[r.meal],r.leaders,r.assignedLeaders,r.missingLeaders,
      r.teachers,r.assignedTeachers,r.missingTeachers,r.notified?'是':'']))
  return '\uFEFF'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')
}
