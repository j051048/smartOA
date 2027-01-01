import type { MealShift } from './meals'

export type ReviewDay = { date:string; approved:number; rejected:number; elapsedSeconds:number }
export type Point = { label:string; values:(number|null)[] }
const day = 86400000
const stamp = (date:string) => Date.parse(date + 'T00:00:00Z')
const iso = (time:number) => new Date(time).toISOString().slice(0,10)

// Inputs are school calendar keys. Do not reinterpret them in the browser's local timezone.
export function periodReviews(today:string, rows:ReviewDay[], period:'week'|'month') {
  const end = stamp(today)
  const start = period === 'month' ? stamp(today.slice(0,8)+'01') : end - (new Date(end).getUTCDay()+6)%7*day
  const byDay = new Map(rows.map(row=>[row.date,row]))
  const points:Point[]=[]
  let approved=0, rejected=0, seconds=0
  for(let t=start;t<=end;t+=day) {
    const date=iso(t)
    const item=byDay.get(date)
    const a=item?.approved??0, r=item?.rejected??0
    approved+=a
    rejected+=r
    seconds+=item?.elapsedSeconds??0
    points.push({label:date.slice(5),values:[a+r,a,r]})
  }
  const count=approved+rejected
  const avg=count ? seconds/count : 0
  const elapsed=!count?'—':avg<60?'不足1分':avg<3600?Math.round(avg/60)+'分钟':(avg/3600).toFixed(1)+'小时'
  return {points,count,approved,rejected,elapsed}
}

export function usagePoints(from:string,to:string,rows:{date:string;calls:number;net:number}[]) {
  const start=stamp(from), end=stamp(to)
  const monthly=end-start>=42*day
  const buckets=new Map<string,number[]>()
  const key=(date:string)=>monthly?date.slice(0,7):date
  for(let t=start;t<=end&&t<=start+365*day;t+=day) buckets.set(key(iso(t)),[0,0])
  for(const row of rows) {
    const bucket=buckets.get(key(row.date))
    if(bucket && row.date>=from && row.date<=to) {bucket[0]+=row.calls; bucket[1]+=row.net}
  }
  return Array.from(buckets,([label,values])=>({label:monthly?label:label.slice(5),values}))
}

export function mealPoints(shifts:MealShift[],month:string,showClosed:boolean) {
  const buckets=new Map<string,number[]>()
  for(const row of shifts) {
    if(row.date.slice(0,7)!==month || row.state==='cancelled') continue
    const label=row.date.slice(5)
    const counts=buckets.get(label)??[0,0,0,0]
    if(row.submittedAt || row.overdue || row.state==='missed') counts[0]++
    if(row.submittedAt) counts[1]++
    if(row.state==='abnormal') {counts[2]++; if(row.caseState==='done') counts[3]++}
    buckets.set(label,counts)
  }
  return Array.from(buckets.keys()).sort().map(label=>{
    const [due,submitted,abnormal,closed]=buckets.get(label)!
    return {label,values:[due?Math.round(submitted*1000/due)/10:null,abnormal,...(showClosed?[closed]:[])]}
  })
}

export function foodPoints(rows:{createdAt:string;state:string;overdue:boolean}[]):Point[] {
  const months=new Map<string,number[]>()
  for(const item of rows) {
    const time=Date.parse(item.createdAt)
    if(item.state==='recorded' || !Number.isFinite(time)) continue
    const month=new Date(time+8*3600000).toISOString().slice(0,7)
    const values=months.get(month)??[0,0,0]
    values[0]++
    if(item.state==='done') values[1]++
    if(item.overdue) values[2]++
    months.set(month,values)
  }
  return Array.from(months.keys()).sort().map(label=>({label,values:months.get(label)!}))
}
