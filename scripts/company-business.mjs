// Use the same calendar, renewal policy and fixed-point conversion as the signed commercial ledgers.
import {canSee} from './company-staff.mjs'
import {reportView,syncAlerts} from './company-reports.mjs'
import {elapsedMs,eventCost,eventRevenue,failureCode,fixed,money} from './company-gateway.mjs'
import {remoteFleet} from './company-remote.mjs'
import {wecomStats} from './company-wecom.mjs'

const blank=()=>({contractCents:0,receivedCents:0,pendingCents:0,unissuedCents:0,due:0,renewed:0,
  opened:0,closed:0,rated:0,stars:0,calls:0,unpriced:0,success:0,failed:0,running:0,
  rev:0n,spent:0n,refunded:0n,latency:0,samples:0,days:new Map(),failures:{}})
function day(row,date){
  if(!row.days.has(date))row.days.set(date,{date,success:0,failed:0,running:0})
  return row.days.get(date)
}
function finish({stars,rev,spent,refunded,latency,days,...r}){
  return {...r,score:r.rated?Math.round(100*stars/r.rated)/100:0,...money(rev,spent),refunded:fixed(refunded),
    averageMs:r.samples?Math.round(latency/r.samples):null,days:[...days.values()].sort((a,b)=>a.date.localeCompare(b.date))}
}
export function business({db,ensure,clock,directory,transaction},ref,month){
  return transaction(()=>{
    const me=directory.identify(ref)
    ensure(['ops','finance'].includes(me.role),'无权查看经营看板',403)
    const now=clock().toISOString(),today=new Date(Date.parse(now)+28800000).toISOString().slice(0,10)
    const current=today.slice(0,7),first=new Date(current+'-01T00:00:00Z')
    first.setUTCMonth(first.getUTCMonth()-11)
    if(month===undefined)month=current
    ensure(typeof month==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(month)&&month>=first.toISOString().slice(0,7)&&month<=current,
      '请选择最近十二个月内的月份')
    const rows=new Map()
    for(const r of db.prepare(`SELECT c.schoolCode,c.name,c.enabled,a.keyHash IS NOT NULL AS connected,
        p.month,p.quota,p.available,p.observedAt,p.receivedAt,p.low FROM customers c LEFT JOIN service_accounts a USING(schoolCode)
        LEFT JOIN service_points p USING(schoolCode) ORDER BY c.schoolCode`).iterate()){
      if(!canSee(me,r.schoolCode))continue
      const {schoolCode,name,quota,available,observedAt}=r
      const stale=[observedAt,r.receivedAt].some(t=>Date.parse(now)-Date.parse(t)>86400000||Date.parse(t)>Date.parse(now)+120000)
      rows.set(schoolCode,{schoolCode,name,enabled:!!r.enabled,connected:!!r.connected,renewal:'',
        points:r.connected&&r.month===current?{month:current,quota,available,observedAt,low:!stale&&!!r.low,stale}:null,...blank()})
    }
    const schools=[...rows.keys()],scope=JSON.stringify(schools)
    if(me.role==='ops')for(const {schoolCode,status} of remoteFleet(db,me,now))rows.get(schoolCode).site=status
    syncAlerts(db,today,now)
    const report=reportView(db,{today,username:me.username,schools,income:true})
    for(const a of report.alerts)rows.get(a.schoolCode).renewal=a.stage
    for(const r of report.income)if(r.month===month){
      const row=rows.get(r.schoolCode)
      row.contractCents+=r.contractCents
      row.receivedCents+=r.receivedCents
      row.pendingCents+=r.pendingCents
      row.unissuedCents+=r.unissuedCents
    }
    for(const r of db.prepare(`SELECT a.schoolCode,EXISTS(SELECT 1 FROM agreements b WHERE a.schoolCode=b.schoolCode
       AND b.fromMonth=strftime('%Y-%m',a.toMonth||'-01','+1 month')) renewed FROM agreements a
       WHERE a.toMonth=? AND a.schoolCode IN (SELECT value FROM json_each(?))`).iterate(month,scope)){
      const row=rows.get(r.schoolCode)
      row.due++
      row.renewed+=r.renewed
    }
    // Preserve calls = completed requests. Count accepted calls separately from billable outcomes.
    for(const r of db.prepare(`SELECT schoolCode,state,charged,inputTokens,outputTokens,inputCostCents,outputCostCents,unitPriceCents,
        hold,reason,createdAt,finishedAt,date(createdAt,'+8 hours') AS day
        FROM gateway_calls WHERE schoolCode IN (SELECT value FROM json_each(?)) AND month=?`).iterate(scope,month)){
      const row=rows.get(r.schoolCode)
      const state=r.state==='released'?'failed':r.state
      row[state]++
      day(row,r.day)[state]++
      if(state==='running')continue
      row.calls++
      row.spent+=eventCost(r)
      row.rev+=eventRevenue(r)
      const ms=elapsedMs(r)
      if(ms!==null){row.samples++;row.latency+=ms}
      if(state==='failed'){
        if(!r.inputTokens)row.unpriced++
        // Successful calls also release unused holds. Only failed calls get a full refund.
        row.refunded+=BigInt(r.hold)
        const code=failureCode(r.reason)
        row.failures[code]=(row.failures[code]||0)+1
      }
    }
    for(const r of db.prepare(`SELECT v.schoolCode,v.rating,strftime('%Y-%m',c.createdAt,'+8 hours') created,
         strftime('%Y-%m',v.updatedAt,'+8 hours') updated FROM service_cases v JOIN cases c ON v.id=c.id
         WHERE v.schoolCode IN (SELECT value FROM json_each(?))`).iterate(scope)){
      const row=rows.get(r.schoolCode)
      if(r.created===month)row.opened++
      if(r.rating&&r.updated===month){row.closed++;row.rated++;row.stars+=r.rating}
    }
    const totals=blank(),keys=Object.keys(totals).filter(k=>k!=='days'&&k!=='failures')
    let enabled=0,connected=0,expiring=0,low=0
    for(const row of rows.values()){
      if(row.enabled)enabled++
      if(row.connected)connected++
      if(row.renewal)expiring++
      if(row.points?.low)low++
      for(const key of keys)totals[key]+=row[key]
      for(const item of row.days.values()){
        const d=day(totals,item.date)
        for(const k of ['success','failed','running'])d[k]+=item[k]
      }
      for(const [code,n] of Object.entries(row.failures))totals.failures[code]=(totals.failures[code]||0)+n
    }
    return {month,now,schools:schools.length,enabled,connected,expiring,low,...finish(totals),
      wecom:wecomStats(db,schools,month),rows:Array.from(rows.values(),finish)}
  })
}
