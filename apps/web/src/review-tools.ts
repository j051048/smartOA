import type { ContractDoc } from './contract-review.ts'
import { positions, type Position } from '../../shared/correction-items.ts'
import type { Claim, User } from './office.ts'
import type { Result } from './finance-review.ts'
import { priceLocation } from './voucher.ts'
import type { Brief } from '../../shared/approval-brief.ts'
import { boardRows } from './review-board.ts'

// These are local display thresholds only. They never alter eligibility, policy or workflow.
export function decisionRows(user: User, claims: Claim[], briefs: Record<number, Brief>,
  amountCents: number, hours: number, now: number) {
  if (!user.roles.some(r=>r==='school_leader'||r==='supervising_leader')) return []
  return boardRows(user,claims,briefs).map(({claim,reason,rank})=>{
    const held=claim.budget?.state==='held' ? claim.budget : undefined
    const before=held && held.amountCents+held.availableAfterCents
    const percent=held && before && Number.isSafeInteger(before) && held.availableAfterCents>=0 &&
      held.amountCents>0 ? (100*held.amountCents/before).toFixed(1)+'%' : ''
    const age=Math.floor((now-Date.parse(claim.createdAt))/3600000)
    const waited=Number.isFinite(age) && age>=0 ? age : null
    const delayed=waited!==null && hours>0 && waited>=hours
    const large=amountCents>0 && claim.amountCents>=amountCents
    const brief=briefs[claim.id]
    const alert=brief?.id===claim.id && brief.revision===claim.revision && brief.overLimit>0
    return {claim,reason,percent,waited,delayed,large,alert,rank}
  }).sort((a,b)=>Number(b.delayed)-Number(a.delayed) || Number(b.alert||b.large)-Number(a.alert||a.large) ||
    a.rank-b.rank || b.claim.amountCents-a.claim.amountCents)
}

// Never bind a suggested return to a different upload, or guess a line from free text.
export type ReturnHint = { text: string; file: number; title: string; position?: Position }
export function returnHints(files: Claim['attachments'], finance?: Result, contracts?: { documents: ContractDoc[] }) {
  const hints: ReturnHint[]=[]
  const points=new Map<number, Position[]>()
  function source(id:number) {
    if (!points.has(id)) points.set(id,positions(id,finance,contracts))
    return points.get(id)!
  }
  const add=(title:string,text:string,id?:number|null,point?:Position)=>{
    const file=id == null ? 0 : files.findIndex(f=>f.id===id)+1
    if (id!=null && !file) return
    if (!hints.some(h=>h.text===text && h.file===file && h.position?.page===point?.page && h.position?.line===point?.line))
      hints.push({title,text,file,position:point})
  }
  for (const item of finance?.issues??[]) {
    if (!finance || finance.status==='running' || finance.status==='not_run') break
    const loc=priceLocation(item,finance)
    if (loc) {
      const index=Number(loc.key.slice(5))
      const point=source(loc.id).find(p=>p.label==='明细 '+(index+1))
      const field=finance.thresholdBasis==='line_amount'?'行合计':'单价'
      add('核对'+field,'请核对第 '+(index+1)+' 项的数量和'+field+'，并补充相应说明。',loc.id,point)
    } else if (['duplicate_invoice','duplicate_file','duplicate_invoice_copy'].includes(item.code)) {
      const numbers=item.attachmentId ? source(item.attachmentId).filter(p=>p.label==='发票号码') : []
      add('核对重复凭证','请核对票号及原件，移除重复凭证或补充说明。',item.attachmentId,numbers.length===1?numbers[0]:undefined)
    } else if (item.code==='receipt_amount_mismatch'||item.code==='invoice_amount_mismatch'||item.code==='document_amount_mismatch') {
      add('核对合计','请核对报账金额与发票、签收单合计，并说明差额原因。')
    } else if (item.code==='missing_rows'||item.code==='incomplete_row') {
      add('补齐明细','请补齐品名、数量和单价，并核对明细合计。',item.attachmentId)
    }
  }
  for (const doc of contracts?.documents??[]) {
    if (doc.state!=='ready') continue
    for(const risk of doc.analysis?.findings??[]) {
      if (risk.level==='low' || doc.review?.decisions.some(d=>d.code===risk.code && d.decision==='dismissed')) continue
      const point=source(doc.id).find(p=>p.label===risk.title && risk.evidence.some(e=>e.page===p.page && e.line===p.line))
      if(point) add('核实合同条款','请核实标注的合同条款并补充依据。',doc.id,point)
    }
  }
  return hints
}

// A shortcut only changes what is being read. Signing remains a two-step action.
export function reviewShortcut(e:Pick<KeyboardEvent,'key'|'altKey'|'metaKey'|'ctrlKey'|'shiftKey'|'isComposing'|'repeat'|'defaultPrevented'>) {
  if (e.defaultPrevented || e.isComposing || e.repeat || !e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
  switch (e.key.toLowerCase()) {
    case 'arrowup': return 'previous'
    case 'arrowdown': return 'next'
    case '[': return 'previousRisk'
    case ']': return 'nextRisk'
    case 'o': return 'original'
  }
}
