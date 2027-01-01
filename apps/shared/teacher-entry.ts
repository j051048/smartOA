export type LatestDraft = {
  id: number
  title: string
  category: 'procurement' | 'repair' | 'rental' | 'service' | 'travel'
  updatedAt: string
  returned: boolean
}

// The home page gets only a pointer. Neither client should rebuild a draft from this summary.
export function recentDraft(draft: LatestDraft | null | undefined, categories: Record<string,string>, today?: string) {
  if (!draft || !Number.isSafeInteger(draft.id) || draft.id < 1 || typeof draft.title !== 'string' ||
      !Object.prototype.hasOwnProperty.call(categories,draft.category)) return
  const time = Date.parse(draft.updatedAt)
  if (!Number.isFinite(time)) return
  const local = new Date(time + 8 * 3600000).toISOString()
  const date = local.slice(0,10)
  const when = (date === today ? '今天' : date.replace(/-/g, '/')) + ' ' + local.slice(11,16)
  return {
    id: draft.id,
    label: draft.returned ? '继续补件' : '继续填写',
    title: draft.title.trim() || categories[draft.category] + '报账',
    stamp: '云草稿 · ' + when,
  }
}

export function greeting(now = Date.now()) {
  const hour = new Date(now + 8 * 3600000).getUTCHours()
  return hour < 6 || hour >= 18 ? '晚上好' : hour < 12 ? '上午好' : hour < 14 ? '中午好' : '下午好'
}

export const claimSteps = ['上传凭证', '核对信息', '确认提交']

// File IDs survive sorting and a reopened draft. A replacement must never redirect
// the user to a different file that happens to occupy the same row.
export type ConfirmationEdit = 'amount' | 'description' | 'project' | 'resubmission-note' | number
export function confirmationAnchor(target: ConfirmationEdit, files: { id: number }[], repair: boolean, mini = false) {
  if (typeof target === 'number') {
    if (!Number.isSafeInteger(target) || target <= 0 || !files.some(file => file.id === target)) return
    return mini ? '#attachment-' + target : '[data-draft-code="' + target + '"]'
  }
  if (target === 'amount' && repair) return
  if (mini && target === 'project') return '#budget-panel'
  return (mini ? '#claim-' : '#draft-') + target
}

type Requirement = { code: string; label: string; min: number; max: number }
type Material = { id: number; code?: string; name?: string }

// Existing files can satisfy a missing requirement after reclassification. Check
// all excess files first, regardless of the school's display order.
export function materialIssue(rules: Requirement[], files: Material[]) {
  const unknown = files.find(file => !rules.some(r => r.code === file.code))
  if (unknown) return { kind: 'classify', id: unknown.id, label: '选择材料类型',
    hint: '请为已上传的材料选择类型。' + (unknown.name || '') } as const
  let missing: Requirement | undefined
  for (const rule of rules) {
    const group = files.filter(file => file.code === rule.code)
    if (group.length > rule.max) return { kind: 'reduce', id: group[rule.max].id, label: '调整材料',
      hint: '「' + rule.label + '」最多 ' + rule.max + ' 份，请改类或移除多余材料。' } as const
    if (!missing && group.length < rule.min) missing = rule
  }
  if (!missing) return
  const count = missing.min - files.filter(file => file.code === missing.code).length
  const hint = '「' + missing.label + '」还缺 ' + count + ' 份。'
  if (files.length >= 8) return { kind: 'reduce', label: '调整材料',
    hint: hint + '已达 8 份上限，请改类或移除多余材料。' } as const
  return { kind: 'upload', code: missing.code, label: '补充' + missing.label,
    hint: hint + '可上传或修改已有材料的类型。' } as const
}

export type Simulation = {
  steps: string[]
  preference: {category: LatestDraft['category']; projectCode: string | null; count: number; sampled: number} | null
}

export function simulatedPath(sim?: Simulation) {
  if (!sim || !Array.isArray(sim.steps)) return ''
  if (sim.steps.length === 0) return '暂未匹配到可用审批人，请联系管理员核对流程。'
  if (sim.steps.length > 4 || !sim.steps.every(s => typeof s === 'string' &&
    /^(部门负责人|财务人员|分管领导|校领导)(（另有 [1-9]\d* 人会签）)?$/.test(s))) return ''
  return '预计审批 · ' + sim.steps.join(' → ') + '。以正式提交时的配置为准。'
}

type ProjectChoice = {code: string; name: string; balance: {availableCents: number}}
export function recentChoice(sim: Simulation | undefined, current: LatestDraft['category'], selected: string,
  projects: ProjectChoice[], amount: number, labels: Record<string,string>) {
  const pick=sim?.preference
  if (!pick || !Object.prototype.hasOwnProperty.call(labels,pick.category) ||
      !Number.isSafeInteger(pick.count) || !Number.isSafeInteger(pick.sampled) ||
      pick.count<2 || pick.count>pick.sampled || pick.sampled>20 || pick.count*2<=pick.sampled ||
      !Number.isSafeInteger(amount) || amount<=0) return
  const fund = !selected && pick.projectCode ? projects.find(p=>p.code===pick.projectCode &&
    p.balance.availableCents>=amount) : undefined
  if (pick.category === current && !fund) return
  return { category: pick.category, project: fund?.code,
    reason: '本人最近 '+pick.sampled+' 笔归档中有 '+pick.count+' 笔为'+labels[pick.category],
    label: '使用'+(pick.category === current?'':labels[pick.category])+
      (fund ? (pick.category===current?'':' · ')+fund.name : '') }
}
