import { archivePath, type ArchivePage, type ArchiveRow, type ReadArchives } from '../../shared/archive-query.ts'
import type { Modules } from '../../shared/school-modules'
import type { FoodBoard } from '../../shared/food'
import type { MealBoard } from '../../shared/meals'
import type { TravelBoard } from '../../shared/travel'
import type { PurchaseBoard } from '../../shared/purchases'
import type { MeetingRow, HostedRow } from './meetings'
import type { InboxRow, SentRow } from './announcements'
import type { MeetingTask } from '../../shared/meeting-tasks'
import type { RepairRow } from './repairs'
import type { LeaveRow } from './leaves'
import type { BookingRow } from './venues'
import { permissions, type Claim, type User } from './office.ts'
import { foodAccess } from './food.ts'
import { shiftDay, firstDay, lastDay, type Schedule } from './schedule.ts'
import { deskRows, findRows, priorityQueues, type DeskRow, type Workbench } from './desk.ts'
import { isSearchBatch, searchPath, type SearchBatch } from '../../shared/desk-query.ts'

export const searchTypes = {
  claim: '报账', leave: '请假', repair: '报修', booking: '预约', announcement: '通知',
  meeting: '会议', followup:'会议督办', task: '日程', purchase: '采购', travel: '差旅', food: '校园食安', meal: '陪餐',
}
export type SearchType = keyof typeof searchTypes
export function searchType({ kind }: DeskRow): SearchType {
  return kind === 'approval' || kind === 'return' || kind === 'application' ? 'claim' : kind
}

// Never store attachments, opinions, evidence or expense details in the drawer.
function summarize(row: Claim | ArchiveRow, owner: User) {
  const { id, claimNo, revision, submitterName, unitName, category, amountCents, title, state,
    stage, createdAt, archiveNo } = row
  const canDecide='canDecide' in row && row.canDecide, canResubmit='canResubmit' in row && row.canResubmit
  return deskRows.claimRow({ id, claimNo, revision, submitterName, unitName, category, amountCents,
    title, state, stage, createdAt, canDecide, canResubmit, archiveNo }, owner.id === row.submitterId && owner.roles.includes('teacher'))
}

type FetchList = <T>(path: string) => Promise<T>
type Job = { type: SearchType; label: string; read: () => Promise<DeskRow[]>; archive?: ReadArchives<DeskRow> }

export function searchJobs(user: User, modules: Modules, today: string, get: FetchList) {
  const jobs: Job[] = []
  if (!user.enabled) return jobs
  const add = (type: SearchType, read: Job['read'], label: string = searchTypes[type]) => jobs.push({ type, read, label })
  const access = permissions(user)
  const from = shiftDay(today,-30), to = shiftDay(today,30)
  add('task', async () => {
    const list = await get<Schedule[]>('schedules?from=' + (from < firstDay ? firstDay : from) + '&to=' + (to > lastDay ? lastDay : to))
    return list.filter(row => !row.leaveId).map(row => deskRows.taskRow(row, today))
  })
  if (access.repairs) add('repair', async () => (await get<RepairRow[]>('repairs')).map(deskRows.repairRow))
  if (access.leaves) add('leave', async () => (await get<LeaveRow[]>('leaves')).map(deskRows.leaveRow))
  if (access.business || access.admin) add('booking', async () => (await get<BookingRow[]>('bookings')).map(deskRows.bookingRow))
  if (access.business) {
    add('announcement', async () => (await get<InboxRow[]>('announcements/inbox')).map(deskRows.announcementRow))
    add('meeting', async () => (await get<MeetingRow[]>('meetings/mine')).map(deskRows.meetingRow))
  } else if (access.admin) {
    add('announcement', async () => (await get<SentRow[]>('announcements/sent')).map(deskRows.announcementRow))
    add('meeting', async () => (await get<HostedRow[]>('meetings/hosted')).map(deskRows.meetingRow))
  }
  if (access.business || access.admin) add('followup', async () => (await get<MeetingTask[]>('meetings/tasks')).map(deskRows.followupRow))
  if (foodAccess(user)) {
    if (modules.food) add('food', async () => (await get<FoodBoard>('food')).rows.map(deskRows.foodRow))
    if (modules.meals) add('meal', async () => (await get<MealBoard>('meals')).shifts.map(deskRows.mealRow))
    if (modules.purchases) add('purchase', async () => (await get<PurchaseBoard>('purchases')).rows.map(deskRows.purchaseRow))
  }
  if (foodAccess(user) && modules.budgets) add('travel', async () => (await get<TravelBoard>('travels')).rows.map(deskRows.travelRow))
  if (access.reviewer) add('claim', async () => (await get<Claim[]>('claims?scope=processedOpen')).map(row => summarize(row,user)), '已办报账')
  if (access.business) {
    const archive: ReadArchives<DeskRow> = async (page,terms,snapshot) => {
      const result=await get<ArchivePage>(archivePath(page,100,{keyword:terms},snapshot,true))
      return {...result,items:result.items.map(row=>summarize(row,user))}
    }
    jobs.push({type:'claim',label:'归档报账',archive,read:async()=>(await archive(1,'',0)).items})
  }
  return jobs
}

// Preserve successful lists on partial failure. Closing the drawer stops both queued and in-flight reads.
export async function loadSearch(jobs: Job[], live: () => boolean) {
  const failed: string[] = []
  const lists: DeskRow[][] = []
  let next = 0
  async function worker() {
    while (live() && next < jobs.length) {
      const i = next++
      try { lists[i] = await jobs[i].read() }
      catch { failed.push(jobs[i].label) }
    }
  }
  await Promise.all([worker(),worker(),worker()])
  return live() ? { rows: lists.flat(), failed } : undefined
}

// Normal case: one authorized history snapshot plus the separately paged archive. Compatibility
// with the preceding server and independent partial results on a domain failure are retained.
export async function batchSearch(jobs: Job[], user: User, today:string, text: string, type: SearchType | '',
  get: FetchList, live: () => boolean): Promise<{ rows:DeskRow[]; failed:string[]; batch?:SearchBatch }|undefined> {
  const selected = jobs.filter(job => !type || type === job.type)
  if (!live() || !selected.length) return
  const history = selected.filter(job => !job.archive)
  let response: unknown
  try {
    response = await get(searchPath(text, selected.map(job => job.type)))
  } catch (error) {
    if (!live()) return
    if (Number((error as {status?:number})?.status ?? 0)<500)
      return {rows:[],failed:selected.map(job=>job.label)}
  }
  if (!live()) return
  if (!isSearchBatch(response)) return loadSearch(history,live)
  const rows: DeskRow[] = []
  const failed: string[] = []
  for (const job of history) {
    const list = response.groups[job.type] ?? []
    try {
      const convert = job.type === 'claim' ? (row:Claim) => summarize(row,user)
        : job.type === 'task' ? (row:Schedule) => deskRows.taskRow(row,today)
        : deskRows[`${job.type}Row`]
      for (const item of list) rows.push(convert(item as never))
    } catch { failed.push(job.label) }
  }
  return {rows,failed,batch:response}
}

function created({ item }: DeskRow) {
  return 'date' in item ? item.date : item.createdAt
}

export function searchRecords(data: Workbench, jobs: Job[], history: DeskRow[]) {
  const { todo, mine } = priorityQueues(data)
  const allowed = new Set(jobs.map(job => job.type))
  const seen = new Set<string>()
  const accept = (row: DeskRow) => {
    if (seen.has(row.key) || !allowed.has(searchType(row))) return false
    seen.add(row.key)
    return true
  }
  // A task always wins. Next prefer a history record containing the archive number over its lighter home summary.
  return [...todo.filter(accept), ...history.concat(mine).filter(accept)
    .sort((a,b) => Date.parse(created(b)) - Date.parse(created(a)))]
}

export function selectResults(rows: DeskRow[], query: string, type: SearchType | '') {
  if (!query.trim() && !type) return []
  return findRows(type ? rows.filter(row => searchType(row) === type) : rows, query)
}
