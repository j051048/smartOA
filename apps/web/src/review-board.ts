import { signals, type Brief, type Light } from '../../shared/approval-brief.ts'
import { onAgreement } from '../../shared/claim-flow.ts'
import { approvers, permissions, type Claim, type User } from './office.ts'

export const boardLabels = {
  all: '全部待审', risk: '红灯提醒', review: '待核查', wait: '识别中', joint: '会签或加签',
  contract: '合同待复核', receipt: '签收待核实', budget: '预算预警', final: '本次签后归档', unknown: '待取摘要',
}
export type BoardFilter = keyof typeof boardLabels
export type BoardRow = {
  claim: Claim
  tags: BoardFilter[]
  reason: string
  rank: number
}

function priority(tags: BoardFilter[], brief?: Brief, light?: Light) {
  if (brief?.late) return { rank: 0, reason: '新识别结果待跟进' }
  if (light?.tone === 'red') return { rank: 1, reason: light.title + ' · ' + light.text }
  if (tags.includes('review')) {
    const reason = tags.includes('contract') ? boardLabels.contract : tags.includes('receipt') ? boardLabels.receipt : '需人工核查'
    return { rank: 2, reason }
  }
  if (tags.includes('budget')) return { rank: 3, reason: boardLabels.budget }
  if (!brief) return { rank: 4, reason: boardLabels.unknown }
  if (brief.waiting) return { rank: 5, reason: boardLabels.wait }
  if (light?.tone === 'amber') return { rank: 6, reason: light.title + ' · ' + light.text }
  return { rank: 7, reason: tags.includes('joint') ? boardLabels.joint : '待审批' }
}

// These flags describe a reviewer’s pending evidence. They never authorize or replace a decision.
export function boardRows(user: User, items: Claim[], briefs: Record<number, Brief>): BoardRow[] {
  if (!user.enabled || !permissions(user).reviewer) return []
  const seen = new Set<number>()
  const rows: BoardRow[] = []
  for (const claim of items) {
    if (claim.state !== 'in_review' || !claim.canDecide || claim.submitterId === user.id ||
        !user.roles.includes(approvers[claim.stage - 1]) || seen.has(claim.id)) continue
    seen.add(claim.id)
    const tags: BoardFilter[] = []
    const b = briefs[claim.id]
    const joint = claim.flow?.steps.some(s => s.stage === claim.stage && s.kind !== 'primary')
    if (joint) tags.push('joint')
    if (claim.budget?.warning) tags.push('budget')
    if (onAgreement(claim, approvers).archive) tags.push('final')
    const current = b?.id === claim.id && b.revision === claim.revision
    const light = current ? signals(b)[0] : undefined
    if (!current) tags.push('unknown')
    else {
      if (light?.tone === 'red') tags.push('risk')
      if (b.contractsPending) tags.push('contract')
      if (b.pendingReceipts || b.incompleteReceipts) tags.push('receipt')
      if (b.late || b.pendingChecks || b.needsVerification || b.contractsPending || b.pendingReceipts ||
          b.incompleteReceipts || b.materialGaps || b.discrepancies) tags.push('review')
      if (b.waiting) tags.push('wait')
    }
    rows.push({ claim, tags, ...priority(tags, current ? b : undefined, light) })
  }
  return rows
}

export function boardUnits(rows: BoardRow[]) {
  const groups = new Map<string, { name: string; count: number; cents: number }>()
  for (const { claim } of rows) {
    const name = claim.unitName
    const group = groups.get(name) ?? { name, count: 0, cents: 0 }
    group.count++
    group.cents += claim.amountCents
    groups.set(name, group)
  }
  return [...groups.values()].sort((a,b) => b.cents - a.cents || a.name.localeCompare(b.name, 'zh-CN'))
}

export function boardView(rows: BoardRow[], unit: string, filter: BoardFilter) {
  const choices = unit ? rows.filter(row => row.claim.unitName === unit) : rows
  const selected = filter === 'all' ? choices : choices.filter(row => row.tags.includes(filter))
  return {
    selected,
    counts: (key: BoardFilter) => key === 'all' ? choices.length : choices.filter(row => row.tags.includes(key)).length,
    cents: selected.reduce((total, row) => total + row.claim.amountCents, 0),
    ids: unit || filter !== 'all' ? selected.map(row => row.claim.id) : null,
  }
}

export function nextReview(rows: BoardRow[], visibleIds?: number[]) {
  const visible = visibleIds && new Set(visibleIds)
  let next: BoardRow | undefined
  for (const row of rows) {
    if (visible && !visible.has(row.claim.id)) continue
    if (!next || row.rank < next.rank || (row.rank === next.rank &&
      Date.parse(row.claim.createdAt) < Date.parse(next.claim.createdAt))) next = row
  }
  return next
}
