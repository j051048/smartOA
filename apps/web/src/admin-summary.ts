export type SchoolSummary = {
  checkedAt:string; school:string; staff:number; teachers:number; units:number; teachingUnits:number
  readyUnits:number; affected:number; firstUnit:number; firstName:string; issue:string; standard:boolean
  year:number; budgetOn:boolean; budgetPublished:boolean; formal:boolean; confirmed:number; bands:number
}
type Task={title:string;detail:string;key:string;unit?:number}
export function priorities(s:SchoolSummary|undefined,status:'ok'|'degraded'|undefined,pool?:string){
  const entries:Task[]=[]
  if(!status || status==='degraded')entries.push({title:status?'服务运行异常':'服务状态待核验',detail:'检查数据库、识别服务和后台审核队列',key:'maintenance'})
  if(!s)entries.push({title:'开校信息暂不可用',detail:'请刷新或打开开校检查核对配置',key:'onboarding'})
  else {
    if(!s.teachers)entries.push({title:'还没有报账教师',detail:'导入教职工，分配部门和角色',key:'import'})
    if(s.affected)entries.push({title:s.affected+' 名教师的审批路径需要调整',detail:s.firstName+' · '+s.issue,key:'approvals',unit:s.firstUnit})
    if(!s.standard)entries.push({title:'核对必经审批岗位',detail:'当前未全面采用学校标准四级审批，请核对适用规则',key:'approvals'})
    if(!s.formal || s.confirmed<s.bands)entries.push({title:!s.formal?'报账制度尚未正式发布':'还有 '+(s.bands-s.confirmed)+' 个金额档待核定',detail:'核定材料要求并预览发布影响',key:'policies'})
    if(s.budgetOn && !s.budgetPublished)entries.push({title:s.year+' 年预算尚未发布',detail:'请财务负责人配置并发布预算，再复查可试办部门',key:'onboarding'})
  }
  if(pool===undefined)entries.push({title:'学校积分数据待核验',detail:'打开账单重新读取本月用量',key:'billing'})
  else if(pool && pool!=='未启用')entries.push({title:'学校积分池'+pool,detail:'核对当月用量、套餐和可用额度',key:'billing'})
  return entries
}
