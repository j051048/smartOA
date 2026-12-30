// Both clients render the assignment snapshot, never the school's current policy.
export type SignKind = 'primary' | 'co' | 'added'
export type SignState = 'waiting' | 'pending' | 'approved' | 'rejected' | 'closed'
export interface SignStep {
  stage: number
  name: string
  kind: SignKind
  state: SignState
  reason: string
}
export interface ClaimFlow { ruleName: string; ruleVersion?: number; version: number; steps: SignStep[] }
export interface Signer { id: number; name: string; unitName: string }
export interface SignRequest { stage: number; version: number; userId: number; reason: string }
type Routed = { stage: number; flow?: ClaimFlow | null }
export const kindLabels = { primary: '主审', co: '会签', added: '加签' }
const stateLabels = { waiting: '未到达', pending: '待审批', approved: '已同意', rejected: '已退回', closed: '已终止' }

export function signLabel(role: string, kind?: SignKind) {
  return !kind || kind === 'primary' ? role : role + ' · ' + kindLabels[kind]
}

export function flowGroups(item: Routed, labels: readonly string[]) {
  const steps = item.flow?.steps ?? []
  return labels.map((name, index) => {
    const stage = index + 1
    const members = steps.filter(s => s.stage === stage)
    if (!members.length) return null
    const signed = members.filter(s => s.state === 'approved').length
    const state = (['rejected', 'pending', 'closed', 'waiting'] as const)
      .find(value => members.some(s => s.state === value)) ?? 'approved'
    return {
      stage, name, state,
      progress: members.length > 1 ? signed + '/' + members.length + ' 已同意' : '',
      members: members.map(s => ({ ...s, role: kindLabels[s.kind], status: stateLabels[s.state] })),
    }
  }).filter(group => group !== null)
}

// Only the last outstanding signer advances the workflow or settles the budget.
export function onAgreement(item: Routed, labels: readonly string[]) {
  const steps = item.flow?.steps
  const remaining = steps?.filter(s => s.stage === item.stage && s.state === 'pending').length ?? 1
  const next = labels.find((_, i) => i + 1 > item.stage && (!steps?.length || steps.some(s => s.stage === i + 1)))
  const archive = remaining === 1 && !next
  // A peer may sign while this dialog is open. Closing the stage could settle the budget.
  const message = remaining > 1 ? '本环节另有 ' + (remaining - 1) + ' 人待签。全员同意后' +
      (next ? '转交' + next + '审批。' : '自动归档。')
    : !remaining ? '请刷新单据，核对当前审批人。'
    : next ? '同意后转交' + next + '审批。' : '终审同意后，系统将自动归档。'
  return { archive, finalStage: !next, message }
}

export function signRequest(item: Routed & { state: string; canDecide: boolean }, userId: number, text: string): SignRequest | null {
  const reason = text.trim()
  if (!item.canDecide || item.state !== 'in_review' || !item.flow ||
    !item.flow.steps.some(s => s.stage === item.stage && s.state === 'pending') ||
    !Number.isSafeInteger(item.flow.version) || item.flow.version < 0 ||
    !Number.isSafeInteger(userId) || userId <= 0 || !reason || [...reason].length > 200) return null
  return { stage: item.stage, version: item.flow.version, userId, reason }
}
