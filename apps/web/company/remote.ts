import type {DispatchOrder,Target,Ticket} from './company'

export const siteStates={online:'在线',warning:'运行异常',offline:'离线',waiting:'待上报',unbound:'未接入'}
export const signal={ok:'正常',warn:'预警',down:'不可用',unknown:'未检测'}
export const readings={api:'办公服务',database:'数据库',backup:'备份',ai:'AI 服务'}
export const incidents={offline:'心跳中断',api:'办公服务异常',database:'数据库异常',backup:'备份异常',ai:'AI 服务异常',disk:'磁盘空间不足',upgrade:'升级异常'}
export const incidentStates={open:'待确认',ack:'跟进中',resolved:'已解除'}
export const scopes={inspect:'查看健康详情',upgrade:'查看健康详情并派发一次升级'}
export const permissions={pending:'待审批',active:'生效中',expired:'已到期',revoked:'已撤销',denied:'已驳回',used:'已使用'}
export const jobStates={queued:'待领取',offered:'已领取',running:'升级中',success:'已升级',rolled_back:'已回退',failed:'升级失败',manual:'需现场处理',cancelled:'已取消'}
export const results={ready:'已通过准备检查',applied:'版本已切换',restored:'已恢复原版本',not_staged:'校方尚未备齐文件',preflight:'预检未通过',incompatible:'版本不兼容',interrupted:'升级中断',upgrade_failed:'升级失败',rollback_failed:'回退失败',expired:'等待超时',revoked:'授权已撤销'}
export const operations={issue:'签发接入密钥',rotate:'轮换接入密钥',disable:'停用接入密钥',approve:'同意授权',deny:'驳回申请',revoke:'撤销授权',
  request:'申请限时授权',queue:'派发升级',ack:'确认告警',ticket:'转售后工单',cancel:'取消升级',resolve:'解除升级告警'}
export type SiteState=keyof typeof siteStates
export type Incident={id:number;kind:keyof typeof incidents;state:keyof typeof incidentStates;openedAt:string;updatedAt:string;owner:string;note:string;ticket:number}
export const consents={pending:'待校方许可',approved:'校方已许可',denied:'申请已拒绝',revoked:'已撤回',expired:'许可已过期',used:'许可已使用'}
type Consent={state:keyof typeof consents;startsAt:string;endsAt:string;decisionNote:string;dispatchId:string;release:string;sequence:number;mode:DispatchOrder['mode']}
export type Permission={id:number;ticket:number;scope:keyof typeof scopes;minutes:number;requestedBy:string;requester:string;approver:string;state:keyof typeof permissions;reason:string;note:string;createdAt:string;expiresAt:string;consent:Consent|null}
export type Job={id:string;grantId:number;ticket:number;dispatchId:string;mode:DispatchOrder['mode'];target:Target;state:keyof typeof jobStates;code:keyof typeof results|'';operator:string;createdAt:string;updatedAt:string;expiresAt:string}
export type RemoteBoard={
  schoolCode:string;version:number;keyHint:string;keyActive:boolean;lastSeen:string;allowUpgrade:boolean;status:SiteState;now:string
  serviceEnrolled:boolean;serviceActive:boolean
  health:null|(Record<keyof typeof readings,keyof typeof signal>&{performance?:{requests:number;serverErrors:number;meanMs:number|null;cpuPercent:number|null;memoryPercent:number|null};diskFreePercent:number|null;release:string;revision:string;schema:number})
  fleet:Array<{schoolCode:string;name:string;status:SiteState;lastSeen:string;openAlerts:number}>
  alerts:Incident[];grants:Permission[];jobs:Job[]
  audit:Array<{id:number;actor:string;action:string;detail:string;createdAt:string}>
}
export type Change={action:'issue'|'rotate'|'disable'|'request'}|{action:'ack'|'ticket'|'resolve';alert:Incident}|
  {action:'approve'|'deny'|'revoke'|'queue';grant:Permission}|{action:'cancel';job:Job}
export const tone=(s:string)=>['offline','down','open','manual','failed'].includes(s)?'red':
  ['warning','warn','pending','rolled_back','ack'].includes(s)?'amber':['online','ok','active','success'].includes(s)?'':
  ['queued','running','offered','waiting'].includes(s)?'blue':'slate'
export const inFlight=(j:Job)=>['queued','offered','running'].includes(j.state)
export const canQueue=(d:DispatchOrder,b:RemoteBoard)=>d.schoolCode===b.schoolCode&&d.action==='upgrade'&&d.state==='pending'&&
  !b.jobs.some(j=>j.dispatchId===d.id&&['success','rolled_back','manual'].includes(j.state))
export const canRequest=(t:Ticket,b:RemoteBoard)=>t.schoolCode===b.schoolCode&&t.state!=='closed'&&
  (!b.serviceEnrolled||(b.serviceActive&&t.customer&&(t.customerState==='open'||t.customerState==='working')))
export const consented=(g:Permission,b:RemoteBoard,now:number)=>!b.serviceEnrolled||
  b.serviceActive&&g.consent?.state==='approved'&&Date.parse(g.consent.endsAt)>now
export const panes={alerts:'异常告警',access:'限时授权',jobs:'升级与回退',tickets:'售后工单',audit:'操作记录'}
export type Pane=keyof typeof panes
