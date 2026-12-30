// Shared by the school browser and offline CLI. API details stay inside the school.
const licenses='admin/commercial/license'
export class ReadinessError extends Error {}
const requireOk=(valid,message)=>{if(!valid)throw new ReadinessError(message)}
export const beijingMonth=now=>new Date(now.getTime()+28800000).toISOString().slice(0,7)

function monthAfter(month){
  const date=new Date(month+'-01T00:00:00Z')
  date.setUTCMonth(date.getUTCMonth()+1)
  return date.toISOString().slice(0,7)
}

// Only consecutive, imported plan months count. A future grant cannot fill an earlier gap.
export function licenseStatus(view,school,now=new Date()){
  const month=beijingMonth(now)
  requireOk(view?.schoolCode===school&&view.currentMonth===month&&view.month===month,'请核对学校校码、北京时间及学校当前账期')
  const plans=new Set(view.plans.filter(g=>g.kind==='plan'&&g.schoolCode===school&&g.importedAt&&
    /^\d{4}-(0[1-9]|1[0-2])$/.test(g.month)).map(g=>g.month))
  const active=view.active===true&&plans.has(month)
  let missing=month
  if(active)while(plans.has(missing))missing=monthAfter(missing)
  const utc=new Date(now.getTime()+28800000).toISOString().slice(0,10)
  const end=new Date(Date.parse(missing+'-01')-86400000).toISOString().slice(0,10)
  const daysLeft=active?(Date.parse(end)-Date.parse(utc))/86400000:0
  const status=!view.configured?'unconfigured':active?(daysLeft<=7?'expiring':'active'):
    [...plans].some(m=>m<month)?'expired':plans.size?'future':'missing'
  return {school,month,status,valid:!!view.configured&&active,through:active?end:null,daysLeft,
    firstMissing:missing,laterPlan:[...plans].some(m=>m>missing)}
}

export function checkOnboarding(report,schoolName){
  requireOk(report?.school===schoolName,'开校报告与交付学校不一致')
  requireOk(report.formal===true&&report.bands>0&&report.confirmed===report.bands,'请先在报账制度中核定全部金额档并正式发布')
  requireOk(JSON.stringify(report.requiredStages)==='[1,2,3,4]','请先核对四级必经审批岗位')
  const units=report.units.filter(u=>u.teachers>0)
  requireOk(units.length,'请先导入组织和经办教师')
  requireOk(units.every(u=>u.coverage?.complete===true&&u.coverage.total>0&&u.coverage.total===u.coverage.passed),
    '请在开校检查中补齐所有教师和类别金额档的审批路线')
  requireOk(!(report.budgetEnabled||report.budgetRequired)||report.budgetPublished===true,'请先发布年度预算')
  requireOk(units.every(u=>u.ready===true&&u.coverage.eligible===u.teachers),'请核对各部门的可用预算、项目和试办条件')
}
async function statusOf(api){
  const status=await api('status')
  requireOk(status?.service==='campus-office'&&status.status==='ok'&&status.mode==='school','请检查目标学校服务的运行模式与可用性')
  return status
}


// Callers validate the handoff and proof locally. The server authenticates the signed license at preview and import.
export async function acceptance({api,school,dispatch:d,proof,grant,apply=false,confirm,isolated=false,clock=()=>new Date(),compareVersions,expectedImported}){
  const live=d.mode==='docker'
  requireOk(!apply||confirm===school,'执行须确认本校校码')
  requireOk(!apply||isolated===!live,'文件演练需要 --isolated 并限隔离学校，正式验收不能使用此参数')
  requireOk(Date.parse(proof.deployedAt)<=clock().getTime(),'请核对部署时间与系统时钟')
  const matches=g=>g&&Object.keys(grant).every(k=>k==='baseSerial'||g[k]===grant[k])
  const input={file:d.license}
  async function preflight(){
    const status=await statusOf(api)
    if(live){
      let pair
      const web=await api('version.json')
      try{pair=compareVersions(status,web)}catch{throw new ReadinessError('请检查学校 API 与 Web 发布版本及构建标识')}
      requireOk(pair.version===d.target.release&&pair.revision===d.target.revision,'运行中版本与交付包版本或提交标识不一致')
    }
    const profile=await api(licenses)
    requireOk(profile.configured===true&&profile.schoolName===d.schoolName&&profile.currentMonth===d.month&&
      profile.schoolCode===school&&beijingMonth(clock())===d.month,'学校身份、授权公钥或当前账期与交付单不匹配')
    const delivery=await api('admin/delivery')
    requireOk(delivery.expectedSchema===d.target.schema&&delivery.migration==='verified','请先核实学校数据库迁移记录及目标结构版本')
    checkOnboarding(await api('admin/onboarding'),d.schoolName)
    requireOk(status.rulesReady===true,'学校报账制度尚未就绪')
    return profile
  }
  await preflight()
  const preview=await api(licenses+'/preview',input)
  requireOk(matches(preview),'学校预览的套餐与授权原件不符')
  const summary={school,mode:d.mode,action:d.action,month:d.month,serial:d.serial,versionVerified:live}
  if(!apply)return {...summary,result:'preview',imported:!!preview.importedAt}
  requireOk(expectedImported===undefined||expectedImported===!!preview.importedAt,'套餐导入状态已改变，请重新预检')
  requireOk(beijingMonth(clock())===d.month,'账期已改变，请重新核对授权')
  if(!preview.importedAt){
    const imported=await api(licenses+'/import',input)
    requireOk(matches(imported)&&imported.importedAt,'未确认授权导入结果，请重新预检')
  }
  const profile=await preflight()
  const acceptedAt=clock(),license=licenseStatus(profile,school,acceptedAt)
  requireOk(license.valid&&profile.grants.some(g=>matches(g)&&g.importedAt),'学校授权台账未匹配有效套餐，请重新核对')
  requireOk(Date.parse(proof.deployedAt)<=acceptedAt.getTime(),'请核对部署时间与系统时钟')
  const receipt={format:'campus-acceptance-v1',deployment:proof,schoolCode:school,month:d.month,
    serial:d.serial,acceptedAt:acceptedAt.toISOString(),licenseImported:true,onboardingReady:true,versionVerified:live}
  return {...summary,result:live?'accepted':'rehearsed',license,receipt}
}
