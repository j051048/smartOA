export const servicePath='admin/service'
export const states={open:'待受理',working:'处理中',resolved:'待确认',closed:'已关闭'}
export const grantStates={pending:'待校方确认',approved:'校方已同意',denied:'已拒绝',revoked:'已撤回',expired:'已过期',used:'已使用'}
export const labels={create:'提交工单',reply:'补充反馈',rate:'确认解决并评价',approve:'同意授权',deny:'拒绝授权',revoke:'撤回授权'}
export const ratings=['很不满意','不满意','一般','满意','很满意']
export type Action=keyof typeof labels
export type Issue={
  id:number;title:string;priority:'normal'|'high';state:keyof typeof states;version:number
  createdAt:string;updatedAt:string;rating:number;comment:string
  messages:{side:'school'|'company';text:string;createdAt:string}[]
}
export type Grant={
  id:number;ticket:number;title:string;requester:string;operator:string;scope:'inspect'|'upgrade';minutes:number
  reason:string;state:keyof typeof grantStates;decisionNote:string;createdAt:string;expiresAt:string;startsAt:string;endsAt:string
  dispatchId:string;release:string;sequence:number;mode:'docker'|'files_only'|''
}
type Balance={month:string;quota:string;available:string;observedAt:string;low:boolean}
type Board={
  now:string;month:string;schoolCode:string;page:number;size:number;total:number;tickets:Issue[];grants:Grant[]
  renewals:{toMonth:string;daysLeft:number;stage:string}[];points:Balance|null
}
export type Status={configured:boolean;connected:boolean;balance:Balance|null;board:Board|null}
export type Selection={action:'create'}|{action:'reply'|'rate';issue:Issue}|{action:'approve'|'deny'|'revoke';grant:Grant}

export function draftFor(target:Selection) {
  return {priority:'normal',title:'',text:'',rating:0,accepted:false,start:'',
    scheduled:'grant' in target && target.grant.scope==='upgrade'}
}

// Scheduling and display share a fixed school timezone even on a travelling administrator's phone.
export function beijing(value:string) {
  const instant=Date.parse(value)
  return Number.isFinite(instant)?new Date(instant+8*3600000).toISOString().slice(0,16).replace('T',' '):'—'
}
export function windowStart(value:string,now:number) {
  const stamp=Date.parse(value+':00+08:00')
  if(!Number.isFinite(stamp) || beijing(new Date(stamp).toISOString())!==value.replace('T',' ') ||
      stamp<=now || stamp>now+7*86400000)throw Error('请按北京时间选择未来 7 天内的开始时间。')
  return new Date(stamp).toISOString()
}

export function serviceCommand(target:Selection,draft:ReturnType<typeof draftFor>,requestId:string,now=Date.now()) {
  const {action}=target
  const text=draft.text.trim(),title=draft.title.trim()
  if((action!=='rate' && !text) || (action==='create' && !title))throw Error('请补充完整信息。')
  if(text.length>(action==='create'||action==='reply'?500:240) || title.length>100)throw Error('请缩短填写内容。')
  if(action==='create')return {action,requestId,title,text,priority:draft.priority}
  if('issue' in target) {
    const {id,version,state}=target.issue
    if(action==='reply' && state!=='closed')return {action,requestId,id,version,text}
    if(action!=='rate' || state!=='resolved')throw Error('工单状态已变化，请刷新。')
    if(!Number.isInteger(draft.rating) || draft.rating<1 || draft.rating>5)throw Error('请先选择满意度。')
    return {action,requestId,id,version,rating:draft.rating,comment:text}
  }
  const {id,state}=target.grant
  if(state!==(action==='revoke'?'approved':'pending'))throw Error('授权状态已变化，请刷新。')
  const base={action,requestId,id,note:text}
  if(action!=='approve')return base
  if(!draft.accepted)throw Error('请核实申请人、授权范围和起止时间后再同意。')
  return {...base,startsAt:draft.scheduled?windowStart(draft.start,now):''}
}
