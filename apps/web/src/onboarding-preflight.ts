import type { Modules } from '../../shared/school-modules'
import type { Coverage } from './coverage'
import { categories, type Category } from './reimbursement.ts'

export type Applicant = { id:number; name:string; username:string; head:boolean; path:string[]; current:string[]; problem:string }
export type Unit = { id:number; name:string; staff:number; teachers:number; routed:number; projects:number;
  fundedProjects:number; ready:boolean; applicants:Applicant[]; coverage:Coverage }
export type Report = { school:string; year:number; formal:boolean; policyVersion:number; confirmed:number; bands:number;
  ranges:{ category:Category; fromCents:number; toCents:number; confirmed:boolean }[]; riskVersion:number
  budgetEnabled:boolean; budgetRequired:boolean; budgetPublished:boolean; foodEnabled:boolean; halls:number; units:Unit[]
  requiredStages:number[]; preflight?:Preflight }
type Preflight = {
  modules:Modules; financeStaff:number; paymentMode:'strict'|'simple'; defaultCashier:'active'|'unset'|'invalid'
  travelPublished:boolean; hallsMissing:Record<'fix'|'inspect'|'review'|'lead',number>
  wechat:boolean; todoTemplate:boolean; progressTemplate:boolean
  ai:'off'|'unlicensed'|'company'|'local'|'unknown'; aiScenes:number
}
export type Delivery = {state:string; checkedAt:number; backupAt:number; restoreAt:number; alerts:string[]}
export const actions = {
  users:'职工账号', approvals:'审批流程', policies:'报账制度', modules:'学校模块',
  paymentPolicy:'付款设置', meals:'食安岗位', models:'模型管理', maintenance:'运行与交付', billing:'授权与用量',
}
export type SetupTarget = keyof typeof actions
export const labels = {block:'影响试办', review:'需处理', verify:'待核验', ready:'已核对', off:'未启用'}
type State = keyof typeof labels
type Row = {key:string; title:string; state:State; owner:string; detail:string; target?:SetupTarget}

export function fullRoute(r:Report,u:Unit) {
  return r.requiredStages.join(',')==='1,2,3,4' && u.coverage.conflicts.length===0 &&
    u.coverage.total>0 && u.coverage.passed===u.coverage.total
}

// A status explains the selected department or school. Only the server can grant trial eligibility.
export function preflightRows(r:Report,u:Unit,d?:Delivery,now=Date.now()) {
  const rows:Row[]=[]
  function add(key:string,title:string,state:State,owner:string,detail:string,target?:SetupTarget) {
    rows.push({key,title,state,owner,detail,target})
  }
  const admin='学校管理员', ops='部署人员', c=u.coverage, p=r.preflight
  const issues=(area:string)=>new Set(c.warnings.filter(w=>w.area===area).flatMap(w=>w.owners)).size
  const enabled=p?.modules
  const list=enabled && [enabled.budgets && '预算管理',enabled.purchases && '事前采购',enabled.food && '校园食安',
    enabled.meals && '陪餐管理'].filter(Boolean).join('、')
  add('modules','已发布服务',enabled?'ready':'verify',admin,
    enabled?'V'+enabled.version+' · '+(list||'仅核心服务'):'当前版本未返回模块快照，请在学校模块核实。','modules')
  add('staff','经办资格',u.teachers?'ready':'block',admin,
    u.teachers?u.name+' · '+u.teachers+' 名经办教师':'请在'+u.name+'启用至少一名经办教师。','users')
  const locked=r.requiredStages.join(',')==='1,2,3,4'
  add('route','四级审批',fullRoute(r,u)?'ready':!u.teachers?'verify':!c.passed?'block':'review',admin,
    !locked?'未锁定四级必经岗位。':c.conflicts.length?c.conflicts.length+' 条启用规则缺少四级主审。':
    !u.teachers?'导入经办教师后重新检查。':u.name+' · '+c.passed+' / '+c.total+' 组可流转，含临时代理检查。','approvals')
  const pending=Object.entries(categories).filter(([code])=>{
    const bands=r.ranges.filter(b=>b.category===code)
    return !bands.length || bands.some(b=>!b.confirmed)
  }).map(([,name])=>name)
  const formal=r.formal && r.bands>0 && r.bands===r.confirmed && !pending.length
  add('policy','五类材料制度',formal?'ready':!r.formal || !r.confirmed?'block':'review',admin,
    !r.formal?'请先发布正式制度。':'V'+r.policyVersion+' · '+r.confirmed+' / '+r.bands+' 档已核定'+
    (pending.length?'。待核定 · '+pending.join('、'):'。'),'policies')
  const budget=r.budgetEnabled || r.budgetRequired
  const enough=r.budgetPublished && u.fundedProjects>0
  add('budget',r.year+' 年经费',!budget?'off':!enough?'block':!r.budgetEnabled?'review':'ready',
    r.budgetEnabled?'财务人员':admin,
    !budget?'本次普通报账不要求选择经费。':
    (!r.budgetEnabled?'预算入口关闭，既有约束仍生效。调整前请重新开通。':'')+
    (!r.budgetPublished?'请财务在「预算管理」发布当年预算。':!u.projects?'请财务向'+u.name+'分配项目。':
      !u.fundedProjects?'请核对年度、部门和项目余额能否覆盖最低金额。':u.name+' · '+u.fundedProjects+' / '+u.projects+' 个项目额度可用。'),
    r.budgetEnabled?undefined:'modules')
  if(!u.ready && c.passed && r.confirmed && (!budget || enough)) {
    add('eligibility','试办组合','block',admin,'没有经办人、审批、制度和经费同时满足的分段。请在下方全员审批检查中逐项核对。')
  } else if(u.ready && c.eligible<u.teachers) {
    add('eligibility','试办范围','review',admin,c.eligible+' / '+u.teachers+' 名教师可试办，请核对下方全员审批检查。')
  }

  // An older API can still run the original wizard. Never infer missing external or staffing checks.
  if(!p) {
    add('legacy','专项检查','verify',ops,'请核对前后端版本。收付、差旅、食安、微信与 AI 配置尚未完整返回。','maintenance')
  } else {
    if(r.budgetEnabled) {
      const manual=issues('付款'),auto=issues('简易派单')
      const invalid=p.defaultCashier==='invalid'||(p.paymentMode==='simple' && p.defaultCashier!=='active')
      const shortage=p.financeStaff<2
      add('payment','制单与出纳',shortage || manual || invalid || auto?'review':u.teachers?'ready':'verify',admin,
        (p.paymentMode==='simple'?'简易':'严格')+'模式 · 在岗财务 '+p.financeStaff+' 人。'+
        (shortage?'请配齐制单人和独立出纳。':manual?manual+' 名经办教师存在付款岗位冲突，请核对校领导与财务回避。':
          !u.teachers?'待核对申请人回避。':'已检查本部门逐人回避，组批时还需复查。')+
        (invalid?'请重新指定默认出纳。':auto?auto+' 名经办教师的部分路线可能无法自动派单。':''),
        shortage?'users':manual?'approvals':'paymentPolicy')
      const travel=issues('差旅')
      add('travel','差旅申请',!p.travelPublished || travel?'review':u.teachers?'ready':'verify',
        !p.travelPublished?'财务人员':admin,!p.travelPublished?'请财务在「差旅与借款」发布出差标准。':
          travel?'已有标准，'+travel+' 名教师的审批或独立出纳需核对。':
          u.teachers?'出差标准已发布，已检查审批岗位及独立出纳。':'已发布标准，导入教师后核对审批岗位。',
        p.travelPublished && travel?'approvals':undefined)
    } else add('payment','付款与差旅','off',admin,'随预算模块开放，启用后再检查出纳与出差标准。','modules')
    const missing=Object.entries({fix:'食堂负责人',inspect:'食品安全员',review:'食安总监',lead:'校级督办'} as const)
      .flatMap(([key,name])=>{
        const count=p.hallsMissing[key as keyof Preflight['hallsMissing']]
        return count?[name+'缺岗 '+count+' 间']:[]
      })
    const receivers=issues('食堂采购')
    add('food','校园食安',!r.foodEnabled?'off':!r.halls||missing.length||receivers?'review':'ready',
      !r.halls?ops:admin,
      !r.halls?'启用前请在学校食堂名册登记食堂。':r.halls+' 间食堂。'+
      (!r.foodEnabled?'开通后再核对岗位。':(missing.join('、')||'四类岗位均有人在岗。')+
        (receivers?' 食堂采购有 '+receivers+' 人需核对独立验收岗位。':'')),r.foodEnabled && r.halls?'meals':'modules')
    add('wechat','微信与订阅消息',!p.wechat?'off':p.todoTemplate && p.progressTemplate?'verify':'review',ops,
      !p.wechat?'微信登录未配置。':!p.todoTemplate || !p.progressTemplate?
      '需核对'+[!p.todoTemplate&&'审批待办',!p.progressTemplate&&'进度通知'].filter(Boolean).join('、')+'模板。':
      '登录与两种模板已配置。请用真机核对授权、消息送达及跳转。')
    add('ai','AI 辅助审核',p.ai==='off'?'off':p.ai==='unlicensed'?'review':'verify',
      p.ai==='off' || p.ai==='unknown'?ops:admin,
      p.ai==='off'?'模型服务未启用，保留本地规则与人工复核。':p.ai==='unknown'?'暂无法读取模型配置，请复查。':
      p.ai==='unlicensed'?'本月尚无学校套餐授权。':
      (p.ai==='company'?'公司网关':'本地配置')+' · '+p.aiScenes+' / 4 个场景符合路由配置。未发起模型调用。',
      p.ai==='unlicensed'?'billing':'models')
  }
  const live=d?.state==='live' && d.checkedAt>0 && d.checkedAt<=now+60000 && now-d.checkedAt<180000
  const alert=d?.alerts?.some(code=>code.startsWith('backup_') || code==='replica_unavailable')
  add('backup','备份与恢复',!live?'verify':alert || !d.backupAt?'review':!d.restoreAt?'verify':'ready',ops,
    !live?'巡检数据缺失或过期，请核实备份与恢复记录。':alert?'存在备份或副本告警，请在运行与交付中排查。':
    !d.backupAt?'尚无备份记录。':!d.restoreAt?'已有备份，尚无恢复演练记录。':'已有备份及恢复演练记录，请核对本次交付的恢复点。','maintenance')
  const order=Object.keys(labels)
  return rows.sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state))
}
