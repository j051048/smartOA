import type { Category } from './reimbursement'

type Path = {ruleId:number; stages:number[]; original:string[]; current:string[]; problem:string}
type Span = {category:Category; fromCents:number; toCents:number; confirmed:boolean; ruleId:number; ruleName:string}
export type Coverage = {
  spans:Span[]
  groups:{path:Path; owners:number[]}[]
  warnings:{area:string; message:string; owners:number[]}[]
  passed:number; total:number; eligible:number; complete:boolean
  budgets:('none'|'partial'|'full')[]
  conflicts:string[]
}
export type Department = {
  id:number; name:string; applicants:{id:number; name:string; username:string}[]; coverage:Coverage
}
export function checks(unit:Department, funded:boolean, owner=0) {
  const c=unit.coverage
  const names=new Map(unit.applicants.map(a=>[a.id,a.name+'（'+a.username+'）']))
  const people=(ids:number[])=>ids.filter(id=>!owner||id===owner).map(id=>names.get(id)).join('、')
  const byRule=new Map<number,Coverage['groups']>()
  for(const g of c.groups){
    if(owner&&!g.owners.includes(owner))continue
    const k=g.path.ruleId
    const list=byRule.get(k)??[]
    list.push(g)
    byRule.set(k,list)
  }
  return c.spans.flatMap((s,i)=>(byRule.get(s.ruleId)??[]).map(({owners,path})=>{
    const issues:string[]=[]
    if(path.problem)issues.push(path.problem)
    if(path.stages.join(',')!=='1,2,3,4')issues.push('未走满四级')
    if(!s.confirmed)issues.push('制度待核定')
    if(funded && c.budgets[i]==='none')issues.push('无可用经费')
    return {...s,people:people(owners),issues,current:path.current.join(' → '),original:path.original.join(' → '),
      budget:!funded?'未启用预算':c.budgets[i]==='full'?'额度覆盖全档':c.budgets[i]==='partial'?'部分金额可用':'无可用经费'}
  }))
}

export function coverageCsv(units:Department[],funded:boolean,labels:Record<Category,string>,stages:number[]){
  const cell=(s:string)=>'"'+(/^[\s\0]*[=+\-@]/.test(s)?"'":'')+s.replaceAll('"','""')+'"'
  const lines=['部门,经办人,类别,起始金额（元）,截止金额（元）,匹配规则,当前路线,代理到期后,经费,结果,办理岗位']
  function line(...values:string[]){lines.push(values.map(cell).join(','))}
  for(const u of units){
    if(!u.applicants.length)line(u.name,'','','','','','','','','无经办教师，需确认是否纳入','组织管理员')
    if(stages.join(',')!=='1,2,3,4')line(u.name,'','','','','','','','','尚未锁定四级','流程管理员')
    for(const name of u.coverage.conflicts)line(u.name,'','','','',name,'','','','启用规则缺少必经岗位','流程管理员')
    for(const r of checks(u,funded)){
      const roles=[]
      if(!r.confirmed)roles.push('制度管理员')
      if(r.issues.some(v=>v!=='制度待核定'&&v!=='无可用经费'))roles.push('流程管理员')
      if(r.budget==='无可用经费')roles.push('财务')
      line(u.name,r.people,labels[r.category],(r.fromCents/100).toFixed(2),(r.toCents/100).toFixed(2),
        r.ruleName,r.current,r.original,r.budget,r.issues.join('、')||'路线通过',roles.join('、'))
    }
    for(const w of u.coverage.warnings)line(u.name,u.applicants.filter(x=>w.owners.includes(x.id))
      .map(a=>a.name+'（'+a.username+'）').join('、'),w.area,'','','','','','',w.message,w.area==='食堂采购'?'食安负责人':'财务')
  }
  return '\ufeff'+lines.join('\r\n')
}
