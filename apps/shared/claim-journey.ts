import { signLabel, type SignKind, type ClaimFlow } from './claim-flow.ts'
type Journey = {
  revision:number; stage:number; state:string; createdAt:string; archivedAt:string|null; flow?:ClaimFlow|null
  records:{ revision:number; decision:string; stage:number; actorName:string; decidedAt:string; kind?:SignKind }[]
}

// All versions, including decisions made before the current resubmission. No invented dates.
export function claimJourney(c:Journey, stages:readonly string[], format:(date:string)=>string) {
  const rows:{title:string; text:string; warn:boolean}[]=[]
  const push=(title:string,text:string,warn=false)=>rows.push({title,text,warn})
  function decisions(previous:boolean) {
    for(const r of (c.records??[]).filter(r=>previous?r.revision<c.revision:r.revision===c.revision)
      .sort((a,b)=>a.revision-b.revision || Date.parse(a.decidedAt)-Date.parse(b.decidedAt))) {
      const returned=r.decision==='rejected'
      push('第'+r.revision+'版 · '+signLabel(stages[r.stage-1],r.kind)+(returned?'退回':'通过'),
        r.actorName+' · '+format(r.decidedAt),returned)
    }
  }
  decisions(true)
  push(c.revision>1?'第'+c.revision+'版补正重提':'提交申请',format(c.createdAt))
  decisions(false)
  if(c.state==='archived')push('审批归档',c.archivedAt?format(c.archivedAt):'已归档')
  if(c.state==='in_review') {
    const reviewers=c.flow?.steps.filter(p=>p.stage===c.stage && p.state==='pending').map(p=>p.name)??[]
    push('等待'+stages[c.stage-1],reviewers.join('、')||'办理中')
  }
  return rows
}
