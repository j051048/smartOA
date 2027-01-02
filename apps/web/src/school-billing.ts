import { adviceNames } from '../../shared/ai-advice.ts'
import type { AgentCode } from '../../shared/agents'

export const commercialPath = 'admin/commercial'
export const tabs = { overview:'本月概览', license:'授权与充值', usage:'账号用量', orders:'额度追加', statement:'月度对账' }
export type BillingTab = keyof typeof tabs
export const agentLabels = { guide:'报账材料助手', invoice:'发票扫描', receipt:'签收单核算', contract:'合同风险初筛' }
export const prices = { ...agentLabels, inputPrice:'输入单价', outputPrice:'输出单价' }
export const groups = { user:'账号', unit:'部门', event:'调用明细' }
export const states = { running:'预留中', success:'已结算', released:'已释放' }
type Rates = Record<keyof typeof prices,number>
export type Action = 'plan' | 'add'
export type Change = Rates & {
  version:number; action:Action; amount:number; reason:string; actor:string; createdAt:string
}
type Usage = {
  calls:number; success:number; running:number; released:number
  inputTokens:number; outputTokens:number; settled:string; reserved:string
}
export type Board = Rates & {
  managed:boolean; licensed:boolean
  month:string; currentMonth:string; enabled:boolean; version:number; base:number; extra:number
  history:Change[]
  totals:Usage & { available:string; overage:string; agentPoints:string; modelPoints:string }
}
export type Group = Usage & { id:number; label:string }
export type EventRow = {
  source:'agent'|'model'; id:number; service:string; model:string
  userId:number; person:string; unitId:number; unit:string; state:keyof typeof states
  version:number; createdAt:string; inputTokens:number; outputTokens:number; settled:string; reserved:string
}
export type Report = {
  month:string; group:keyof typeof groups; page:number; size:number; total:number
  groups:Group[]; events:EventRow[]
}
export type Selection = { userId?:number; unitId?:number; label:string }

const million = 1_000_000n

// JSON point amounts are decimal strings. Do not round or compare them as floating point.
function micro(value:string) {
  if(!/^\d+(?:\.\d{1,6})?$/.test(value)) throw Error('积分格式不正确，请刷新。')
  const [whole,fraction=''] = value.split('.')
  return BigInt(whole + fraction.padEnd(6,'0'))
}
export function points(value:string|number|bigint) {
  const [whole,fraction=''] = String(value).split('.')
  const decimals=fraction.replace(/0+$/,'')
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g,',') + (decimals ? '.' + decimals : '')
}
export function poolStatus(b:Board) {
  const total = BigInt(b.base) + BigInt(b.extra)
  const used = micro(b.totals.settled) + micro(b.totals.reserved)
  const limit = total * million
  const tenth = limit ? used * 1000n / limit : 0n
  return {
    total:total.toString(), percent:Number(tenth > 1000n ? 1000n : tenth)/10,
    alert:!b.enabled ? (b.managed?'本月未授权':'未启用')
      : used > limit ? (b.licensed?'超过授权额度':'超过模拟额度')
      : used === limit ? (b.licensed?'授权额度用完':'模拟额度用完')
      : tenth >= 800n ? '已占用 80% 以上' : '',
  }
}
export function estimatePoints(input:string,output:string,inputPrice:string,outputPrice:string) {
  if (![input,output].every(v=>/^\d{1,9}$/.test(v)) ||
      ![inputPrice,outputPrice].every(v=>/^\d{1,7}$/.test(v) && Number(v)<=1_000_000)) return '—'
  const cost = BigInt(input)*BigInt(inputPrice)+BigInt(output)*BigInt(outputPrice)
  return points((cost/million)+'.'+(cost%million).toString().padStart(6,'0'))
}
export function billingDraft(b:Board,action:Action) {
  const source = b.enabled ? b : { guide:1, invoice:1, receipt:2, contract:3, inputPrice:5, outputPrice:15 }
  return { action, amount:action==='plan' && b.enabled ? String(b.base) : '', reason:'',
    guide:String(source.guide), invoice:String(source.invoice), receipt:String(source.receipt),
    contract:String(source.contract), inputPrice:String(source.inputPrice), outputPrice:String(source.outputPrice) }
}
export function billingInput(b:Board,draft:ReturnType<typeof billingDraft>,requestId:string) {
  if(b.managed||b.licensed)throw Error('学校已有授权记录，请使用签发文件调整额度。')
  if (b.month!==b.currentMonth) throw Error('历史月份只能查看。')
  if (draft.action==='add' && !b.enabled) throw Error('请先设置本月试算额度。')
  const amount=Number(draft.amount),reason=draft.reason.trim()
  if(!/^\d{1,9}$/.test(draft.amount) || amount<1 || amount>100_000_000)
    throw Error('额度须为 1 至 100,000,000 的整数。')
  if(draft.action==='add' && b.extra+amount>1_000_000_000)
    throw Error('本月模拟追加累计不能超过 1,000,000,000 分。')
  const base = { action:draft.action, month:b.month, version:b.version, amount, reason, requestId }
  const rates:Partial<Rates> = {}
  if (draft.action==='plan') {
    for(const key of Object.keys(prices) as (keyof Rates)[]) {
      const value=draft[key]
      if (!/^\d{1,7}$/.test(value) || Number(value)>1_000_000)
        throw Error(prices[key]+'须为 0 至 1,000,000 的整数。')
      rates[key]=Number(value)
    }
  }
  if(!reason || [...reason].length>200) throw Error('请填写 1 至 200 字的调整原因。')
  return { ...base, ...rates }
}

export function usagePath(month:string,group:Report['group'],page:number,keyword:string,selection?:Selection) {
  const query=new URLSearchParams({month,group,page:String(page)})
  if (keyword.trim()) query.set('keyword',keyword.trim())
  if (group==='event' && selection) {
    if (selection.userId != null) query.set('userId',String(selection.userId))
    if (selection.unitId != null) query.set('unitId',String(selection.unitId))
  }
  return commercialPath+'/usage?'+query
}
export function serviceName(e:EventRow) {
  return e.source==='agent'
    ? agentLabels[e.service as AgentCode] ?? e.service
    : adviceNames[e.service as keyof typeof adviceNames] ?? e.service
}

function csv(rows:(string|number)[][]) {
  // Imported names can begin with a spreadsheet formula, including after a line break.
  const cell=(s:string|number) => typeof s==='number' ? String(s)
    : '"' + (/^[\s\0]*[=+\-@]/.test(s) ? "'" : '') + s.replaceAll('"','""') + '"'
  return '\ufeff'+rows.map(r=>r.map(cell).join(',')).join('\r\n')
}
export function statementCsv(b:Board) {
  const t=b.totals
  return csv([
    [b.licensed?'学校 AI 实时账目（非冻结账单）':'学校 AI 试算对账单（不产生应收）', b.month],
    [b.licensed?'授权版本':'试算版本', b.version],['基础额度',b.base],['追加额度',b.extra],
    ['按次结算',t.agentPoints],['按 Token 结算',t.modelPoints],['已结算合计',t.settled],
    ['处理中预留',t.reserved],['预计可用',t.available],[b.licensed?'超额':'模拟超额',t.overage],
    ['业务次数',t.calls],['成功',t.success],['处理中',t.running],['释放',t.released],
    ['输入 Token',t.inputTokens],['输出 Token',t.outputTokens],
  ])
}
export function usageCsv(r:Report, licensed=false) {
  const month=licensed?'授权月份':'试算月份',settled=licensed?'结算（积分）':'模拟结算（积分）',reserved=licensed?'预留（积分）':'模拟预留（积分）'
  if(r.group==='event')return csv([
    [month,'类型','模型请求号或智能体运行编号','服务','账号编号','姓名','部门编号','部门','受理时间','状态','版本','模型','输入 Token','输出 Token',settled,reserved],
    ...r.events.map(e=>[r.month,e.source==='agent'?'按次':'按 Token',e.id,serviceName(e),e.userId,e.person,e.unitId,e.unit,
      e.createdAt,states[e.state],e.version,e.model,e.inputTokens,e.outputTokens,e.settled,e.reserved]),
  ])
  return csv([
    [month,groups[r.group]+'编号',groups[r.group],'调用','成功','处理中','释放','输入 Token','输出 Token',settled,reserved],
    ...r.groups.map(g=>[r.month,g.id,g.label,g.calls,g.success,g.running,g.released,g.inputTokens,g.outputTokens,g.settled,g.reserved]),
  ])
}
export function saveCsv(name:string,text:string,licensed=false) {
  const href=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}))
  const link=document.createElement('a')
  link.download=(licensed?'AI授权-':'AI试算-')+name+'.csv'
  link.href=href
  link.click()
  setTimeout(()=>URL.revokeObjectURL(href),2000)
}
