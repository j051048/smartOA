export const levels = { receipt: '逐份核对', block: '需退回或排除', explain: '须说明', info: '提示' }
export const decisions = { verified: '已核实', manual: '已按原件核验', explained: '差异已查明',
  dismissed: '已按原件排除误报', escalated: '已移交后续处理', followed: '已跟进' }
export type Item = { key: string; token: string; title: string; attachmentId: number | null; level: keyof typeof levels; messages: string[] }
export type Policy = { riskVersion: number; thresholdCents: number; thresholdBasis: string }
export type Entry = Policy & { item: Item; actor: string; decision: keyof typeof decisions; createdAt: string; note: string; late: boolean }
export type Report = Policy & { formal: boolean; waiting: boolean; canReview: boolean; late: boolean; outstanding: number; items: Item[]; history: Entry[] }
