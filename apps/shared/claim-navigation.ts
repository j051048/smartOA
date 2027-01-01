import type { ArchivePage } from './archive-query.ts'

export function claimPage(input:string, total:number, size:number) {
  const text=input.trim()
  const page=Number(text)
  return /^[0-9]+$/.test(text) && Number.isSafeInteger(page) && page>=1 &&
    page<=Math.ceil(total/size) ? page : undefined
}

// Keep the same snapshot within a browsing session. A deliberate refresh can
// reduce the page count, in which case read the new last page once.
export async function ledgerPage(target:number, size:number, snapshot:number, count:number,
  read:(page:number,snapshot:number)=>Promise<ArchivePage>, live:()=>boolean) {
  let result=await read(target,snapshot)
  if (!live()) return
  const changed='记录已变化，请刷新后重新查看。'
  if (snapshot && (result.total!==count || snapshot!==result.snapshot)) throw Error(changed)
  const last=Math.max(1,Math.ceil(result.total/size))
  if (target<=last) return result
  if (!result.total) return {...result,page:1}
  const initial=result
  result=await read(last,initial.snapshot)
  if (!live()) return
  if (result.total!==initial.total || result.snapshot!==initial.snapshot) throw Error(changed)
  return result
}

type Row = {id:number; claimNo:string}
// Use only rows from the newly authorized page. Prefer the next visible row,
// then a row that has moved up from the next page, before wrapping around.
export function afterApproval<T extends Row>(before:readonly number[], signed:Row, rows:readonly T[]) {
  const remaining=rows.filter(row=>row.id!==signed.id && row.claimNo!==signed.claimNo)
  const at=before.indexOf(signed.id)
  if (at<0) return remaining[0]
  for (const id of before.slice(at+1)) {
    const next=remaining.find(row=>row.id===id)
    if (next) return next
  }
  return remaining.find(row=>!before.includes(row.id)) ?? remaining[0]
}
