// Both clients share the same published opinion format. Keep the input independent of the UI models.
type Returned = {
  revision: number; state: string
  records: { revision: number; decision: string; opinion: string }[]
  attachments: { id: number; name: string; label?: string }[]
}
type Point = {page: number; line: number; box?: number[] | null}
export type VoucherPoints = { documents: {
  id: number; state: string; evidence: (Point & {field: string})[]; lines: Point[]
}[] }
export type ContractPoints = { documents: {
  id: number; state: string; analysis: {findings: {title: string; evidence: Point[]}[]} | null
}[] }

// Material numbers refer to the immutable order of the returned revision, never the current draft.
export type CorrectionItem = {
  index: number; text: string; attachmentId?: number; page?: number; line?: number; explicit: boolean
}
export type Position = { page: number; line: number; label: string }
const marker = /^【补正([1-9]\d?)(?:·材料([1-9]\d?)(?:·第([1-9]\d?)页·第([1-9]\d{0,5})行)?)?】(.+)$/u

export function correctionItems(previous: Returned): CorrectionItem[] {
  const reason = previous.records.filter(r => r.revision === previous.revision && r.decision === 'rejected').pop()?.opinion
  if (!reason || previous.state !== 'rejected') return []
  const items: CorrectionItem[] = []
  const free: string[] = []
  for (const value of reason.split(/\r?\n/)) {
    const line = value.trim()
    if (!line) continue
    const m = marker.exec(line)
    const file = m?.[2] ? previous.attachments[Number(m[2])-1] : undefined
    if (!m || Number(m[1]) !== items.length+1 || (m[2] && !file) || Number(m[3]) > 30 || !m[5].trim()) {
      free.push(line)
      continue
    }
    items.push({ index: items.length+1, text: m[5].trim(), explicit: true,
      ...(file ? {attachmentId: file.id} : {}), ...(m[3] ? {page: Number(m[3]), line: Number(m[4])} : {}) })
  }
  for (const phrase of free.join('\n').split(/[\n；;。]+/u)) {
    const text = phrase.trim()
    if (!text) continue
    // For old free text, only associate an unambiguous name. Never infer coordinates or approval criteria.
    const matches = previous.attachments.filter(f => text.includes(f.name) || (f.label && text.includes(f.label)))
    items.push({index: items.length+1, text, explicit:false, ...(matches.length===1 ? {attachmentId:matches[0].id} : {})})
  }
  return items
}

export function positions(id: number, finance?: VoucherPoints, contracts?: ContractPoints): Position[] {
  const points = new Map<string, Position>()
  const add = (point: Point, label: string) => {
    if (!Number.isSafeInteger(point.page) || point.page < 1 || point.page > 30 ||
        !Number.isSafeInteger(point.line) || point.line < 1 || point.line > 999999 || point.box?.length !== 4) return
    const key = point.page + '/' + point.line
    if (!points.has(key)) points.set(key, {page:point.page, line:point.line, label})
  }
  const bill = finance?.documents.find(d=>d.id===id && d.state==='ready')
  for (const point of bill?.evidence ?? []) add(point,point.field)
  bill?.lines?.forEach((point,i)=>add(point,'明细 '+(i+1)))
  const contract = contracts?.documents.find(d=>d.id===id && d.state==='ready')
  for (const f of contract?.analysis?.findings ?? []) for (const point of f.evidence) add(point,f.title)
  return [...points.values()].sort((a,b)=>a.page-b.page || a.line-b.line)
}

export function returnOpinion(items: readonly {text:string; file:number; position?:Position}[], note: string) {
  const parts=items.map(({text,file,position},i)=>{
    const target = file ? '·材料'+file : ''
    const where = file && position ? '·第'+position.page+'页·第'+position.line+'行' : ''
    return '【补正'+(i+1)+target+where+'】'+text.replace(/[\r\n]+/g,' ').trim()
  })
  return [...parts,note.trim()].filter(Boolean).join('\n')
}
