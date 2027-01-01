// The page never contains approvals, evidence or attachment lists. Load those only via /claims/{id}.
export type ArchiveRow = {
  id:number; claimNo:string; revision:number; submitterId:number; submitterName:string; unitName:string
  category:'procurement'|'repair'|'rental'|'service'|'travel'; amountCents:number; title:string; state:'archived'|'in_review'|'rejected'
  stage:number; createdAt:string; archivedAt:string|null; archiveNo:string|null
}
export type ArchivePage = {
  page:number; size:number; total:number; totalCents:string; snapshot:number; items:ArchiveRow[]
}
export type ArchiveFilter = {keyword:string;category?:string;start?:string;end?:string;state?:string}
export function archivePath(page:number,size:number,filter:ArchiveFilter,snapshot=0,terms=false,processed=false,previous?:ArchivePage) {
  const entries = ['page='+page,'size='+size]
  if(processed){
    entries.push('scope=processed')
    if(filter.state)entries.push('state='+encodeURIComponent(filter.state))
  }
  for(const name of ['keyword','category','start','end'] as const){
    const value=filter[name]?.trim()
    if(value)entries.push((terms&&name==='keyword'?'terms':name)+'='+encodeURIComponent(value))
  }
  if(snapshot>0)entries.push('snapshot='+snapshot)
  const last=previous?.items[previous.items.length-1]
  if(last && previous && previous.snapshot===snapshot && snapshot && previous.page+1===page && previous.size===size) {
    const time=last.archivedAt && Date.parse(last.archivedAt)
    if(processed || time)entries.push('afterId='+last.id)
    if(!processed && time)entries.push('afterTime='+time)
  }
  return 'claims/archive/page?'+entries.join('&')
}

// Converting the aggregate to JS Number before formatting can lose cents for a large school.
export function archiveAmount(cents:string) {
  if(!/^\d+$/.test(cents))throw Error('归档金额格式错误')
  const padded=cents.padStart(3,'0')
  return padded.slice(0,-2).replace(/\B(?=(\d{3})+(?!\d))/g,',')+'.'+padded.slice(-2)
}
export function archiveExport(filter:ArchiveFilter,summary:ArchivePage,batch:number,limit:number) {
  if(!Number.isSafeInteger(batch)||batch<1||batch>Math.ceil(summary.total/limit)||!summary.snapshot)
    throw Error('请核对归档分卷')
  return {filter:{keyword:filter.keyword.trim(),category:filter.category??'',start:filter.start??'',end:filter.end??'',
    snapshot:summary.snapshot,total:summary.total,batch}}
}

export type ReadArchives<T> = (page:number,terms:string,snapshot:number) => Promise<Omit<ArchivePage,'items'> & {items:T[]}>
export type ArchiveResults<T> = { rows:T[]; more:boolean; loading:boolean; failed:boolean }
export function emptyArchives<T>():ArchiveResults<T>{
  return {rows:[],more:false,loading:false,failed:false}
}
// Keep other business lists in memory, but search the full authorized archive on demand.
export function archiveLookup<T>(publish:(state:ArchiveResults<T>)=>void) {
  let read:ReadArchives<T>|undefined, query='', generation=0, page=0, snapshot=0, total=0
  let timer:ReturnType<typeof setTimeout>|undefined
  let state=emptyArchives<T>()
  function apply(next:ArchiveResults<T>){state=next;publish(state)}
  function schedule(loader?:ReadArchives<T>,terms=''){
    ++generation
    clearTimeout(timer)
    read=loader
    query=terms.trim()
    page=snapshot=total=0
    apply({...emptyArchives<T>(),loading:!!read})
    if(read)timer=setTimeout(()=>void load(),240)
  }
  async function load(){
    if(!read)return
    const id=generation
    try{
      const result=await read(page+1,query,snapshot)
      if(id!==generation)return
      if(page && (total!==result.total || snapshot!==result.snapshot))throw Error('归档数据已变化')
      page=result.page
      snapshot=result.snapshot
      total=result.total
      apply({rows:state.rows.concat(result.items),more:page*result.size<total,loading:false,failed:false})
    }catch{
      if(id===generation)apply({...state,more:false,loading:false,failed:true})
    }
  }
  function more(){
    if(!state.more || state.loading)return
    apply({...state,loading:true})
    void load()
  }
  return {schedule,more}
}
