import { adviceNames } from '../../shared/ai-advice.ts'

export const sceneNames = { ...adviceNames, probe: '连通测试', evaluation: '质量评测' }
export const statuses = {
  OK: '成功', BUSY: '服务繁忙', TIMEOUT: '请求超时', INVALID: '响应无效', UNAVAILABLE: '服务不可用',
  DISABLED: '未启用', BUDGET: '预算不足', RUNNING: '处理中', EXPIRED: '已过期',
}
export const ratings = { accurate: '准确', partial: '部分准确', wrong: '不准确', unrated: '未评价' }
export const reasons = { amount: '金额', material: '材料', logic: '判断逻辑', other: '其他' }
export const slotLabels = { default: '默认', a: 'A', b: 'B', c: 'C' }
export type Code = keyof typeof slotLabels
export type Scene = keyof typeof adviceNames
export type Slot = { code: Code; host: string; configured: boolean; models: string[] }
export type Provider = { slot: Code; name: string; model: string; enabled: boolean; inputPrice: number; outputPrice: number }
export type Route = { scene: Scene; slot: Code; enabled: boolean; permitted: boolean }
export type Config = {
  companyManaged?: boolean; licensed?: boolean
  version: number; enabled: boolean; month: string; monthlyCents: number | null; spent: string; reserved: string
  slots: Slot[]; providers: Provider[]; routes: Route[]
  history: { actor: string; reason: string; createdAt: string; version: number }[]
}
export type Probe = {
  id: number; status: keyof typeof statuses; model: string; latencyMs: number; inputTokens: number; outputTokens: number; cost: string
}
export type Stats = {
  key: string; calls: number; success: number; inputTokens: number; outputTokens: number; cost: string
  accurate: number; partial: number; wrong: number; rated: number; eligible: number
}
type Log = Probe & {
  requestId?: string | null
  points?: {
    month: string; version: number; state: 'success'|'running'|'released'; inputPrice: number; outputPrice: number
    held: string; settled: string; released: string; reserved: string
  } | null
  createdAt: string; actor: string; scene: keyof typeof sceneNames; slot: Code; provider: string; attempt: number
  rating: keyof typeof ratings | null; reason: keyof typeof reasons | null; feedbackAt: string | null
}

// Use the admission's exact point strings, never the hidden supplier cost or the row number.
export function pointDetail(row: Pick<Log, 'requestId'|'points'>) {
  const p = row.points
  if (!row.requestId) return { title:'不适用', detail:'' }
  if (!p) return { title:'按请求号查账单', detail:'' }
  const title = p.state === 'running' ? '预留中 ' + p.reserved
    : p.state === 'released' ? '已全额释放' : '已扣 ' + p.settled
  const detail = p.month + ' · V' + p.version + ' · 每百万 Token 输入 ' + p.inputPrice + '、输出 ' + p.outputPrice +
    ' 积分。初始预留 ' + p.held + '，已扣 ' + p.settled + '，释放 ' + p.released + '，仍预留 ' + p.reserved + '。'
  return { title, detail }
}
export type Usage = {
  month: string; total: number; page: number; pageSize: number; summary: Stats; byScene: Stats[]; byProvider: Stats[]; logs: Log[]
}

export function accuracy(row: Pick<Stats, 'accurate' | 'rated'>) {
  return row.rated ? (100 * row.accurate / row.rated).toFixed(1) + '%' : '—'
}
export function money(value: string) {
  const [whole, decimals = ''] = value.split('.')
  return '¥' + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + decimals.replace(/0+$/, '').padEnd(2, '0')
}
export function yuan(cents: number) { return (cents / 100).toFixed(2) }
export function asCents(value: string) {
  const parts = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(value.trim())
  if (!parts) return null
  const amount = Number(parts[1] + (parts[2] || '').padEnd(2, '0'))
  return amount <= 100_000_000 ? amount : null
}

// The quota is set in cents. Usage costs can be as small as one hundred-millionth of a yuan.
function units(value: string) {
  const [whole, decimals = ''] = value.split('.')
  return BigInt(whole + decimals.padEnd(8, '0'))
}
export function budgetState(c: Pick<Config, 'spent' | 'reserved' | 'monthlyCents'>) {
  const limit = c.monthlyCents === null ? null : BigInt(c.monthlyCents) * 1_000_000n
  const used = units(c.spent) + units(c.reserved)
  return {
    percent: limit ? Math.min(100, Number(used * 1000n / limit) / 10) : 0,
    stopped: limit !== null && used >= limit,
    label: limit === null ? '不限额' : !limit ? '暂停调用' : used >= limit ? '已达上限' : '限额生效中',
  }
}

export type DraftProvider = Omit<Provider,'inputPrice'|'outputPrice'> & { inputPrice: string; outputPrice: string }
export function initialDraft(c: Config) {
  return {
    limited: c.monthlyCents !== null, budget: c.monthlyCents === null ? '' : yuan(c.monthlyCents),
    providers: c.providers.map(({ slot, name, model, enabled, inputPrice, outputPrice }): DraftProvider =>
      ({ slot, name, model, enabled, inputPrice: yuan(inputPrice), outputPrice: yuan(outputPrice) })),
    routes: c.routes.map(({ scene, slot, enabled }) => ({ scene, slot, enabled })),
  }
}
export type Draft = ReturnType<typeof initialDraft>

export function sceneConfiguration(c: Config, draft: Draft, note: string) {
  const reason = note.trim()
  if (!reason || [...reason].length > 160) throw Error('请填写 1 至 160 字的调整原因。')
  const routes = c.routes.map(({ scene, permitted }) => {
    const route = draft.routes.find(r => r.scene === scene)
    if (!route) throw Error('请刷新后重新核对场景。')
    if (route.enabled && (!permitted || !c.slots[0]?.configured)) throw Error('请先关闭未获授权或未配置服务的场景。')
    return { scene, enabled: route.enabled }
  })
  return { version: c.version, routes, reason }
}

export function configuration(c: Config, draft: Draft, note: string) {
  const monthlyCents = draft.limited ? asCents(draft.budget) : null
  if (draft.limited && monthlyCents === null) throw Error('月预算须为 0 至 100 万元，最多两位小数。')
  const bySlot = new Set(draft.providers.map(p => p.slot))
  if (!bySlot.size || bySlot.size !== draft.providers.length) throw Error('请至少保留一家供应商，同一服务端连接只能使用一次。')
  const providers = draft.providers.map(p => {
    const slot = c.slots.find(s => s.code === p.slot)
    const saved = c.providers.find(s => s.slot === p.slot)
    if (!slot || ((!slot.configured || !slot.models.includes(p.model)) &&
      (!saved || saved.model !== p.model || p.enabled && !saved.enabled)))
      throw Error('请选择服务端已配置的连接与允许使用的模型。')
    const name = p.name.trim()
    if (!name || [...name].length > 40) throw Error('供应商名称需填写 1 至 40 个字。')
    const inputPrice = asCents(p.inputPrice), outputPrice = asCents(p.outputPrice)
    if (inputPrice === null || outputPrice === null) throw Error('单价须为 0 至 100 万元，最多两位小数。')
    // Project only editable fields. Deployment hosts, credentials and permissions are never part of a change.
    return { slot: p.slot, name, model: p.model, enabled: p.enabled, inputPrice, outputPrice }
  })
  if (new Set(providers.map(p => p.name)).size !== providers.length) throw Error('供应商名称不能相同。')
  const routes = c.routes.map(r => {
    const route = draft.routes.find(e => e.scene === r.scene)
    if (!route || !bySlot.has(route.slot)) throw Error('每个审核场景都要指定已添加的供应商。')
    return { scene: r.scene, slot: route.slot, enabled: route.enabled }
  })
  const reason = note.trim()
  if (!reason || [...reason].length > 160) throw Error('请填写 1 至 160 字的调整原因。')
  return { version: c.version, monthlyCents, providers, routes, reason }
}
