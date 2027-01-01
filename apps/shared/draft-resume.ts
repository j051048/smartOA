// Only a server-confirmed revision may be a merge base. Never derive a base
// from the current form (especially a draft restored from device storage).
type FileRef = { id: number; code?: string; name: string }
type Values = {
  category: string; amountCents: number; title: string; description: string; resubmissionNote?: string
  projectCode?: string; budgetYear?: number; budgetVersion?: number; ruleVersion?: number
  previousId?: number; repairId?: number; attachments: FileRef[]
}
type Revision = Values & { id: number; version: number }
const fields = {
  amountCents: '报账金额', category: '报账类型', description: '报账事由', title: '报账标题',
  projectCode: '经费项目', resubmissionNote: '补正说明', attachments: '报账材料',
}
type Key = keyof typeof fields
export type Choice = 'local' | 'cloud'
export type ConflictRow = { key: Key; label: string; before: string; local: string; cloud: string; choice?: Choice }

const fileKey = (a: FileRef) => [a.id, a.code || '']
function keyOf(item: Values, key: Key) {
  if (key === 'attachments') return JSON.stringify(item.attachments.map(fileKey))
  if (key === 'projectCode') return JSON.stringify([item.projectCode, item.budgetYear, item.budgetVersion])
  const value = item[key]
  return typeof value === 'number' ? value : value?.trim() || ''
}
function show(item: Values, key: Key, labels: Record<string, string>) {
  switch (key) {
    case 'amountCents': return item.amountCents ? '¥ ' + (item.amountCents / 100).toFixed(2) : '未填写'
    case 'category': return labels[item.category] || item.category
    case 'projectCode': return item.projectCode ? item.budgetYear + ' 年度 · ' + item.projectCode + ' · V' + item.budgetVersion : '未选择'
    case 'attachments': return item.attachments.map(a => a.name + '（' + (labels[a.code || ''] || a.code || '待分类') + ' · #' + a.id + '）').join('、') || '无附件'
    default: return item[key]?.trim() || '未填写'
  }
}

// Preserve both independent additions. A deletion/replacement, classification
// change, ambiguous duplicate or more than eight files requires explicit choice.
function appendOnly(base: Values, local: Values, cloud: Values) {
  const samePrefix = (draft: Values) => base.attachments.every((file, i) =>
    draft.attachments[i]?.id === file.id && (draft.attachments[i].code || '') === (file.code || ''))
  if (!samePrefix(local) || !samePrefix(cloud)) return
  const extras = local.attachments.slice(base.attachments.length)
  const additions = cloud.attachments.slice(base.attachments.length)
  if (extras.some(a => additions.some(b => a.id === b.id || a.name === b.name))) return
  const all = [...cloud.attachments, ...extras]
  if (all.length <= 8) return all
}

export function draftResolution<T extends Revision>(base: T, local: Values, cloud: T, labels: Record<string, string>) {
  if (!Number.isSafeInteger(base.id) || base.id < 1 || !Number.isSafeInteger(base.version) || base.version < 1 ||
    base.id !== cloud.id || !Number.isSafeInteger(cloud.version) || cloud.version <= base.version ||
    [base, local, cloud].some(item => item.previousId !== base.previousId || item.repairId !== base.repairId ||
      (base.repairId && (item.amountCents !== base.amountCents || item.category !== base.category)) ||
      !Array.isArray(item.attachments) || item.attachments.length > 8 ||
      item.attachments.some(f => !Number.isSafeInteger(f.id) || f.id < 1) ||
      new Set(item.attachments.map(a => a.id)).size !== item.attachments.length))
    throw new Error('草稿版本、来源或材料有变化，无法安全合并，请保留当前内容并核对云草稿。')
  const rows: ConflictRow[] = []
  const merged: Values = { ...cloud }
  function takeLocal(key: Key, destination = merged) {
    if (key === 'projectCode') {
      destination.budgetVersion = local.budgetVersion
      destination.budgetYear = local.budgetYear
    }
    Object.assign(destination, { [key]: local[key] })
  }
  for (const key of Object.keys(fields) as Key[]) {
    if (keyOf(local, key) === keyOf(base, key) || keyOf(local, key) === keyOf(cloud, key)) continue
    if (keyOf(cloud, key) === keyOf(base, key)) {
      takeLocal(key)
      continue
    }
    if (key === 'attachments') {
      const all = appendOnly(base, local, cloud)
      if (all) { merged.attachments = all; continue }
    }
    rows.push({ key, label: fields[key], before: show(base, key, labels),
      local: show(local, key, labels), cloud: show(cloud, key, labels) })
  }
  const required = rows.map(row => row.key)
  return {
    rows,
    resolve(choices: ConflictRow[]): T {
      const result = { ...merged }
      for (const key of required) {
        const choice = choices.find(c => c.key === key)?.choice
        if (choice === 'local') takeLocal(key, result)
        else if (choice !== 'cloud') throw new Error('请逐项选择保留的内容。')
      }
      // Refresh the policy independently. Never merge a stale rule version.
      return { ...cloud, ...result, ruleVersion: undefined, attachments: result.attachments.map(a => ({ ...a })) }
    },
  }
}
