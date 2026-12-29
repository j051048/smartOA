import type { Claim } from './office'

type Status = 'not_run' | 'running' | 'ready' | 'failed'
export const contractStates = { not_run: '未识别', running: '识别中', ready: '已识别', failed: '识别失败' }
export const riskLevels = { high: '高风险', medium: '中风险', low: '低风险', manual: '待核验' }
export const decisions = { confirmed: '确认', corrected: '纠正', dismissed: '排除' }
export interface Evidence {
  page: number
  line: number
  text: string
  confidence: number
  box: number[]
}
export interface Finding {
  code: string
  title: string
  level: keyof typeof riskLevels
  reason: string
  suggestion: string
  evidence: Evidence[]
}
export interface ContractDocument {
  id: number
  name: string
  state: Status
  error: string | null
  pages: number
  analysis: {
    partyA: string | null
    partyB: string | null
    schoolRole: 'A' | 'B' | 'unknown'
    amountCents: number | null
    notices: string[]
    findings: Finding[]
  } | null
  review: {
    reviewer: string
    reviewedAt: string
    summary: string
    manual: boolean
    decisions: { code: string; decision: keyof typeof decisions; note: string }[]
  } | null
}
export interface ContractReport {
  status: Status
  canReview: boolean
  complete: boolean
  scope: 'preview' | 'full' | 'summary'
  documents: ContractDocument[]
}

export function canSeeOriginal(report?: ContractReport) {
  return report?.scope === 'full' || report?.scope === 'preview'
}

export function needsReview(claim?: Claim, report?: ContractReport) {
  return claim?.stage === 2 && claim.canDecide && claim.attachments.some(file => file.code === 'contract')
    && !(report?.scope === 'full' && report.complete)
}

// 按同一张预览图的归一化坐标绘制，越界或缺失的证据只显示原文。
export function boxStyle(box: number[]) {
  if (!Array.isArray(box) || box.length !== 4 || box.some(n => !Number.isFinite(n) || n < 0 || n > 1)) return
  const [x1, y1, x2, y2] = box
  if (x2 <= x1 || y2 <= y1) return
  const percent = (value: number) => Number((value * 100).toFixed(4)) + '%'
  return { left: percent(x1), top: percent(y1), width: percent(x2 - x1), height: percent(y2 - y1) }
}

export function pageMarks(doc: ContractDocument, page: number) {
  const marks = []
  for (const finding of doc.analysis?.findings ?? []) {
    for (const evidence of finding.evidence ?? []) {
      const style = evidence.page === page && boxStyle(evidence.box)
      if (style) marks.push({ finding, evidence, style })
    }
  }
  return marks
}
