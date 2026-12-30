import { quickEligible, signals, type Brief } from '../../shared/approval-brief.ts'
import type { Claim, Decision } from './office'
import { decisionBody } from './office.ts'
import { ApiError, errorText } from './api.ts'

export function oneSigner(c: Claim, userId: number) {
  const seats=c.flow?.steps.filter(s=>s.stage===c.stage)
  return c.state==='in_review' && c.canDecide && c.submitterId!==userId && !!c.flow &&
    Number.isSafeInteger(c.flow.version) && c.flow.version>=0 && seats?.length===1 &&
    seats[0].kind==='primary' && seats[0].state==='pending'
}

export function reviewFlag(c: Claim, b?: Brief) {
  if (!b || b.id!==c.id || b.revision!==c.revision) return {text:'摘要待核对',tone:'gray'}
  const lights=signals(b)
  const alert=lights.find(row=>row.tone==='red')
  if (alert) return alert
  if (c.budget && (c.budget.warning || c.budget.state!=='held')) return {text:'经费需核对',tone:'amber'}
  if (b.waiting) return {text:'识别中',tone:'gray'}
  if (!b.formal) return {text:'原制度 · 逐笔审核',tone:'gray'}
  if (b.incompleteReceipts) return {text:'签收明细不全',tone:'amber'}
  if (!quickEligible(b)) return lights.find(row=>row.tone==='amber') ?? {text:'需人工核对',tone:'amber'}
  return {text:'未见待核项',tone:'green'}
}

export function batchProblem(c: Claim, userId: number, b: Brief|undefined, action: Decision) {
  if (!oneSigner(c,userId)) return '请单独核对审批岗位'
  if (action==='rejected') return ''
  const flag=reviewFlag(c,b)
  return flag.tone==='green' ? '' : flag.text
}

type Input = {stage:number; decision:Decision; opinion:string; version:number; batch:true}
export type Outcome = { id:number; state:'done'|'failed'|'uncertain'|'skipped'; reason?:string; saved?:Claim }

// Each vote has its own transaction. A transport failure may hide a committed decision, so never replay it.
export async function processQueue(rows: Claim[], actor:number, briefs:Record<number,Brief>, action:Decision,
  note:string, send:(id:number,body:Input)=>Promise<Claim>, active:()=>boolean, report:(r:Outcome)=>void) {
  const seen=new Set<number>()
  let stopped=false
  for (const row of rows) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    const id=row.id
    if (stopped || !active()) {
      stopped=true
      report({id,state:'skipped',reason:'已停止，未发送'})
      continue
    }
    const problem=batchProblem(row,actor,briefs[id],action)
    const data=decisionBody(row.stage,action,note)
    if (problem || !data?.opinion || !row.flow) {
      report({id,state:'skipped',reason:problem || '请核对审批意见'})
      continue
    }
    try {
      const saved=await send(id,{...data,version:row.flow.version,batch:true})
      if (saved.id!==id || saved.revision!==row.revision || saved.claimNo!==row.claimNo ||
        (action==='rejected' ? saved.state!=='rejected' : !(saved.state==='archived' ||
          saved.state==='in_review' && saved.stage>row.stage))) throw new Error('unexpected approval state')
      report({id,state:'done',saved})
    } catch(e) {
      if (!(e instanceof ApiError) || e.disconnected || !e.status || e.status===401 || e.status>=500) {
        report({id,state:'uncertain',reason:'结果未确认，请在已办记录核实后再操作'})
        stopped=true
      } else report({id,state:'failed',reason:errorText(e)})
    }
  }
}

// Bounded reads avoid competing with opening an original document. A refresh cancels obsolete requests.
export async function loadSummaries(rows:Claim[], read:(id:number)=>Promise<Brief>, live:()=>boolean,
  accept:(id:number,brief?:Brief)=>void) {
  let cursor=0
  async function worker() {
    while(live() && cursor<rows.length) {
      const row=rows[cursor++]
      let result:Brief|undefined
      try {
        const b=await read(row.id)
        if (b.id===row.id && b.revision===row.revision) result=b
      } catch { /* Failed items remain individually readable. */ }
      if(live()) accept(row.id,result)
    }
  }
  await Promise.all([worker(),worker(),worker()])
}
