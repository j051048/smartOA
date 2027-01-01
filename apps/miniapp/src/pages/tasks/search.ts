import type { ArchiveRow, ReadArchives } from '../../../../shared/archive-query'
import { canReview, repairRole, type Claim, type User } from '../../office.ts'
import { serviceCatalog } from '../../desk-services.ts'
import { addDays, type Entry } from '../../workbench.ts'
import type { Modules } from '../../../../shared/school-modules'
import { isSearchBatch, searchPath, type SearchBatch } from '../../../../shared/desk-query.ts'

type Lists = Pick<typeof import('../../api'), 'listSchedules'|'listClaims'|'listArchived'|'listRepairs'|'listBookings'|'listLeaves'
  |'listAnnouncements'|'listMeetings'|'listMeetingTasks'|'getMeals'|'getFoodBoard'|'getPurchases'|'getTravels'>

export const groups = {
  claim: '报账', travel: '差旅', leave: '请假', repair: '报修', booking: '预约', announcement: '通知',
  meeting: '会议', followup: '纪要任务', schedule: '日程', purchase: '采购', food: '校园食安', meal: '陪餐',
}
export function group(row: Entry): keyof typeof groups {
  return row.kind === 'mine' || row.kind === 'pending' || row.kind === 'rejected' ? 'claim' : row.kind
}

// The list API also returns line items and opinions. Keep only a clickable summary in the search index.
function summary(c: Claim|ArchiveRow): Entry {
  const { id, claimNo, archiveNo, title, category, amountCents, state, stage, revision, createdAt,
    submitterName, unitName } = c
  const canDecide='canDecide' in c && c.canDecide, canResubmit='canResubmit' in c && c.canResubmit
  return { kind: 'mine', item: { id, claimNo, archiveNo, title, category, amountCents, state, stage, revision,
    createdAt, submitterName, unitName, canDecide, canResubmit } }
}

// Search is explicit. Never fetch histories in the background on home or ordinary task list visits.
export function sources(user: User, config: Modules, today: string, api: Lists) {
  const catalog = serviceCatalog(user, canReview(user), repairRole(user), config)
  const allowed = new Set<string>()
  for (const section of catalog.sections) for (const entry of section.entries) allowed.add(entry.key)
  const jobs: { label: string; kind:keyof typeof groups; read: () => Promise<Entry[]>; archive?: ReadArchives<Entry> }[] = []
  function add(key: string, kind:keyof typeof groups, label: string, read: () => Promise<Entry[]>) {
    if (allowed.has(key)) jobs.push({ kind,label, read })
  }
  add('schedule', 'schedule', '日程', async () => (await api.listSchedules(addDays(today,-30), addDays(today,30)))
    .filter(item => !item.leaveId).map(item => ({ kind:'schedule', item })))
  add('repairs', 'repair', '报修', async () => (await api.listRepairs()).map(item => ({ kind:'repair', item })))
  add('venues', 'booking', '预约', async () => (await api.listBookings()).map(item => ({ kind:'booking', item })))
  add('leaves', 'leave', '请假', async () => (await api.listLeaves()).map(item => ({ kind:'leave', item })))
  add('announcements', 'announcement', '通知', async () => (await api.listAnnouncements()).map(item => ({ kind:'announcement', item })))
  add('meetings', 'meeting', '会议', async () => (await api.listMeetings()).map(item => ({ kind:'meeting', item })))
  add(allowed.has('host') ? 'host' : 'meetings', 'followup', '纪要任务', async () => (await api.listMeetingTasks()).map(item => ({ kind:'followup', item })))
  add('food', 'food', '校园食安', async () => (await api.getFoodBoard()).rows.map(item => ({ kind:'food', item })))
  add('meals', 'meal', '陪餐', async () => (await api.getMeals()).shifts.map(item => ({ kind:'meal', item })))
  add('purchases', 'purchase', '采购', async () => (await api.getPurchases()).rows.map(item => ({ kind:'purchase', item })))
  add('travels', 'travel', '差旅', async () => (await api.getTravels()).rows.map(item => ({ kind:'travel', item })))
  add('processed', 'claim', '已办报账', async () => (await api.listClaims('processedOpen')).map(summary))
  if (allowed.has('archive')) {
    const archive: ReadArchives<Entry> = async (page,terms,snapshot) => {
      const result=await api.listArchived(page,100,terms,snapshot,true)
      return {...result,items:result.items.map(summary)}
    }
    jobs.push({kind:'claim',label:'归档报账',archive,read:async()=>(await archive(1,'',0)).items})
  }
  return jobs
}

export async function loadHistory(jobs: ReturnType<typeof sources>, live: () => boolean) {
  const failures: string[] = []
  const rows: Entry[][] = []
  let next = 0
  async function worker() {
    while (live() && next < jobs.length) {
      const index = next++
      try {
        const entries = await jobs[index].read()
        if (live()) rows[index] = entries
      } catch {
        if (live()) failures.push(jobs[index].label)
      }
    }
  }
  // Leave room for other pages' requests on WeChat. Changing page or account stops unstarted reads.
  await Promise.all([worker(), worker(), worker()])
  if (!live()) return
  const entries: Entry[] = []
  rows.forEach(list => { for (const row of list) entries.push(row) })
  return { failures, entries }
}

export async function batchHistory(jobs:ReturnType<typeof sources>, text:string, type:keyof typeof groups|'',
  get:(path:string)=>Promise<unknown>, live:()=>boolean):Promise<{entries:Entry[];failures:string[];batch?:SearchBatch}|undefined> {
  if (!live()) return
  const selected=jobs.filter(job=>!type||job.kind===type)
  if (!selected.length) return {entries:[],failures:[]}
  let response:unknown
  try { response=await get('/'+searchPath(text,selected.map(job=>job.kind))) }
  catch (e) {
    if (!live()) return
    if(Number((e as {status?:number})?.status??0)<500)
      return {entries:[],failures:selected.map(job=>job.label)}
  }
  if (!live()) return
  const history=selected.filter(j=>!j.archive)
  if (!isSearchBatch(response)) return loadHistory(history,live)
  const entries:Entry[]=[]
  for (const {kind} of history) {
    for (const item of response.groups[kind==='schedule'?'task':kind]??[]) {
      entries.push(kind==='claim'?summary(item as Claim):{kind,item} as Entry)
    }
  }
  return {entries,failures:[],batch:response}
}

function date(row: Entry) {
  if (row.kind === 'schedule' || row.kind === 'meal') return row.item.date
  return row.item.createdAt
}

export function mergeResults(todo: Entry[], own: Entry[], history: Entry[]) {
  const seen = new Set<string>()
  const key = (r: Entry) => group(r) + '/' + r.item.id
  const first = (r: Entry) => {
    if (seen.has(key(r))) return false
    seen.add(key(r))
    return true
  }
  // History can supply an archive number absent from the lighter home response.
  return todo.filter(first).concat(history.concat(own).filter(first).sort((a,b) => Date.parse(date(b)) - Date.parse(date(a))))
}
