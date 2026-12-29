import { adviceNames } from '../../shared/ai-advice.ts'
import { configuration, type Config, type Scene, type Code } from './model-center.ts'
import { fields, facts } from './quality-labels.ts'

export const qualityPath = 'admin/models/quality'
export const sceneLabels = adviceNames
export const sources = { builtin:'内置标准', manual:'人工添加', risk:'风险纠错', advice:'建议纠错', voucher:'票据修正' }
export const runLabels = {
  QUEUED:'等待评测', RUNNING:'评测中', PASSED:'通过', ALERT:'质量预警', FAILED:'评测失败', PUBLISHED:'已发布',
}
export type Field = keyof typeof fields
export type Fact = keyof typeof facts
export const sceneFields: Record<Scene,Field[]> = {
  guide:['CATEGORY','MATERIAL','APPROVAL','INVOICE','RECEIPT','CONTRACT','BUDGET'],
  contract:['PARTY','AMOUNT','PAYMENT_TERMS','ACCEPTANCE','DEADLINE','LIABILITY','CONTRACT','QUALITY'],
  voucher:['AMOUNT','DATE','PARTY','MATERIAL','SIGNATURE','INVOICE','RECEIPT','QUALITY'],
  supplement:['MATERIAL','APPROVAL','INVOICE','RECEIPT','CONTRACT','AMOUNT','DATE','PARTY','SIGNATURE'],
}
export type Sample = {
  id:number; source:keyof typeof sources; scene:Scene; field:Field; expected:boolean|null; active:boolean; version:number
  request:{ task:string; facts:Partial<Record<Field,Fact>>; signals:Partial<Record<Field,string[]>> }
}
export type SampleChange = {id:number; version:number; active:boolean; expected:boolean|null} |
  {scene:Scene; field:Field; fact:Fact; expected:boolean}
export type Reference = {scene:Scene; slot:Code; model:string}
export type Stats = {
  tp:number; tn:number; fp:number; fn:number; failed:number; inputTokens:number; outputTokens:number; cost:string
  accuracy:number|null; missRate:number|null; falseRate:number|null
}
export type Result = {
  slot:Code; model:string; status:string; action:string|null; cost:string; positive:boolean|null
  inputTokens:number; outputTokens:number
}
export type Item = {sample:Sample; baseline:Result|null; candidate:Result|null}
export type Run = {
  id:number; version:number; dataset:string; upgrade:boolean; scenes:Scene[]; state:keyof typeof runLabels
  createdAt:string; actor:string; reason:string; message:string; acknowledged:boolean; ackReason:string|null
  baseline:Stats; candidate:Stats; items:Item[]; models:string[]; changes:string[]; total:number; completed:number
}
export type Version = {version:number; actor:string; reason:string; createdAt:string; available:boolean; models:string}
export type Center = {
  dataset:{digest:string; samples:Sample[]}; runs:Run[]; versions:Version[]; references:Reference[]
}

export const pending = (s:Sample) => !s.active && s.expected === null && s.version === 1
export const enabled = (s:Sample) => s.active && s.expected !== null
export const running = (r:Run) => r.state === 'QUEUED' || r.state === 'RUNNING'
export const unhandled = (r:Run) => (r.state === 'ALERT' || r.state === 'FAILED') && !r.acknowledged
export const className = (v:boolean|null) => v === null ? '待标注' : v ? '专项核查' : '常规核对'
export const percent = (v:number|null) => Number.isFinite(v) ? v!.toFixed(1)+'%' : '—'
export const sceneText = (scenes:Scene[]) => scenes.map(s=>sceneLabels[s]).join('、')
export const digestText = (d:string) => d.slice(0,8)
export const countSamples = (list:Sample[], scenes:Scene[]) => list.filter(s => enabled(s) && scenes.includes(s.scene)).length

// The server retains the most recent trusted target even when a route is temporarily turned off.
export function upgrades(references:Reference[], body:ReturnType<typeof configuration>) {
  return references.filter(old => {
    const route = body.routes.find(r=>r.scene === old.scene && r.enabled)
    const next = route && body.providers.find(p=>p.slot === route.slot && p.enabled)
    return next && (old.slot !== next.slot || old.model !== next.model)
  }).map(r=>r.scene)
}

export function targets(config:Config) {
  return config.providers.filter(p => p.enabled && config.slots.some(s=>s.code===p.slot && s.configured && s.models.length))
}
export function availableScenes(config:Config, slot:Code, model:string) {
  return config.routes.filter(r=>r.enabled && r.permitted && config.providers.some(p=>p.slot===r.slot && p.enabled &&
    (p.slot !== slot || p.model !== model) &&
    config.slots.some(s=>s.code===p.slot && s.configured && s.models.includes(p.model)))).map(r=>r.scene)
}
export function publicationBlock(run:Run, version:number, digest:string) {
  if (!run.upgrade || run.state !== 'PASSED') return '仅通过回归评测的配置可发布。'
  if (run.version !== version) return '当前配置已变化，请重新评测。'
  if (run.dataset !== digest) return '标准集已变化，请重新评测。'
  return ''
}
export function resultLabel(result:Result|null, expected:boolean|null) {
  if (!result) return '—'
  if (result.status !== 'OK' || result.positive == null || expected == null) return '未完成'
  return result.positive === expected ? '正确' : expected ? '漏报' : '误报'
}
export function missed(item:Item) {
  const label = resultLabel(item.candidate,item.sample.expected)
  return label === '误报' || label === '漏报'
}
