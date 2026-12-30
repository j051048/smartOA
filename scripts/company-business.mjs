// Use the same calendar, renewal policy and fixed-point conversion as the signed commercial ledgers.
import {canSee} from './company-staff.mjs'
import {reportView,syncAlerts} from './company-reports.mjs'
import {eventCost,eventRevenue,money} from './company-gateway.mjs'
import {wecomStats} from './company-wecom.mjs'

const blank=()=>({contractCents:0,receivedCents:0,due:0,renewed:0,calls:0,unpriced:0,opened:0,closed:0,rated:0,
  stars:0,rev:0n,spent:0n})
function finish({stars,rev,spent,...r}){
  return {...r,score:r.rated?Math.round(100*stars/r.rated)/100:0,...money(rev,spent)}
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
    syncAlerts(db,today,now)
    const report=reportView(db,{today,username:me.username,schools,income:true})
    for(const a of report.alerts)rows.get(a.schoolCode).renewal=a.stage
    for(const r of report.income)if(r.month===month){
      const row=rows.get(r.schoolCode)
      row.contractCents+=r.contractCents
      row.receivedCents+=r.receivedCents
    }
    for(const r of db.prepare(`SELECT a.schoolCode,EXISTS(SELECT 1 FROM agreements b WHERE a.schoolCode=b.schoolCode
       AND b.fromMonth=strftime('%Y-%m',a.toMonth||'-01','+1 month')) renewed FROM agreements a
       WHERE a.toMonth=? AND a.schoolCode IN (SELECT value FROM json_each(?))`).iterate(month,scope)){
      const row=rows.get(r.schoolCode)
      row.due++
      row.renewed+=r.renewed
    }
    for(const r of db.prepare(`SELECT schoolCode,state,charged,inputTokens,outputTokens,inputCostCents,outputCostCents,unitPriceCents
        FROM gateway_calls WHERE schoolCode IN (SELECT value FROM json_each(?)) AND month=? AND state<>'running'`).iterate(scope,month)){
      const row=rows.get(r.schoolCode)
      row.calls++
      row.spent+=eventCost(r)
      row.rev+=eventRevenue(r)
      if(r.state!=='success'&&!r.inputTokens)row.unpriced++
    }
    for(const r of db.prepare(`SELECT v.schoolCode,v.rating,strftime('%Y-%m',c.createdAt,'+8 hours') created,
         strftime('%Y-%m',v.updatedAt,'+8 hours') updated FROM service_cases v JOIN cases c ON v.id=c.id
         WHERE v.schoolCode IN (SELECT value FROM json_each(?))`).iterate(scope)){
      const row=rows.get(r.schoolCode)
      if(r.created===month)row.opened++
      if(r.rating&&r.updated===month){row.closed++;row.rated++;row.stars+=r.rating}
    }
    const totals=blank(),keys=Object.keys(totals)
    let enabled=0,connected=0,expiring=0,low=0
    for(const row of rows.values()){
      if(row.enabled)enabled++
      if(row.connected)connected++
      if(row.renewal)expiring++
      if(row.points?.low)low++
      for(const key of keys)totals[key]+=row[key]
    }
    return {month,now,schools:schools.length,enabled,connected,expiring,low,...finish(totals),
      wecom:wecomStats(db,schools,month),rows:Array.from(rows.values(),finish)}
  })
}
