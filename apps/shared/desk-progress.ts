// 基于“我的申请”中的实际节点判断。已验收的维修转报账后只统计关联报账，避免重复。
export function isInProgress(kind: string, item: object): boolean {
  if (!('state' in item) || typeof item.state !== 'string') return false
  switch (kind) {
    case 'travel':
      // 在报账审批中只统计关联报账单。
      return !['reviewing','closed','rejected','cancelled'].includes(item.state)
    case 'purchase':
      return ['pending','contract','review'].includes(item.state)
        || item.state === 'active' && (!('heldCents' in item) || item.heldCents !== 0)
    case 'food':
      return ['triage', 'rectify', 'verify'].includes(item.state)
    case 'claim':
    case 'application':
    case 'mine':
      return item.state === 'in_review'
    case 'booking':
      return item.state === 'pending' || item.state === 'approved'
    case 'leave':
      return ['pending', 'approved', 'closing'].includes(item.state)
    case 'repair':
      // returned 是退给维修方重新报价，报修人仍在等待维修。
      return ['new', 'assigned', 'checking', 'pricing', 'returned', 'working', 'paused', 'accepting'].includes(item.state)
    default:
      return false
  }
}
