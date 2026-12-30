// The company records evidence supplied by the site. No credentials or connectivity to a school.
import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {checkTarget,digest,encode,parseAcceptance,parseDispatch} from './delivery-format.mjs'
import {licenseFile} from './company-ledger.mjs'

export function initDispatches(db){
  db.exec(String.raw`
    CREATE TABLE IF NOT EXISTS dispatches(
      id TEXT PRIMARY KEY,schoolCode TEXT NOT NULL REFERENCES customers,month TEXT NOT NULL,
      serial TEXT NOT NULL REFERENCES issuer_license, action TEXT NOT NULL CHECK(action IN ('install','adopt','upgrade')),
      mode TEXT NOT NULL CHECK(mode IN ('docker','files_only')), target TEXT NOT NULL,sha256 TEXT NOT NULL UNIQUE,
      content TEXT NOT NULL, createdAt TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','accepted','cancelled')),
      note TEXT NOT NULL DEFAULT '',finishedAt TEXT NOT NULL DEFAULT '',backup TEXT NOT NULL DEFAULT '',
      receiptHash TEXT NOT NULL DEFAULT '',receipt TEXT NOT NULL DEFAULT '',
      deploymentId INTEGER UNIQUE REFERENCES deployments,ticket INTEGER UNIQUE REFERENCES cases,
      CHECK ((state='accepted')=(receiptHash<>'' AND receipt<>'')),
      CHECK ((state='accepted' AND mode='docker')=(deploymentId IS NOT NULL))
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_dispatch_per_site ON dispatches(schoolCode,mode) WHERE state='pending';
    CREATE INDEX IF NOT EXISTS dispatch_history ON dispatches(schoolCode,mode,state,createdAt);
    CREATE TRIGGER IF NOT EXISTS preserve_dispatch BEFORE UPDATE OF id,schoolCode,month,serial,action,mode,target,sha256,content,createdAt ON dispatches
      BEGIN SELECT RAISE(ABORT,'immutable dispatch'); END;
    CREATE TRIGGER IF NOT EXISTS preserve_result BEFORE UPDATE OF state,receipt,receiptHash,backup,deploymentId,note,finishedAt ON dispatches
      WHEN OLD.state IN ('accepted','cancelled') BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
    CREATE TRIGGER IF NOT EXISTS keep_dispatch BEFORE DELETE ON dispatches
      BEGIN SELECT RAISE(ABORT,'immutable history'); END;
  `)
}
export function cancelDispatches(db,schoolCode,now){
  db.prepare("UPDATE dispatches SET state='cancelled',finishedAt=?,note='学校停用或更名，需重新核对' WHERE schoolCode=? AND state='pending'").run(now,schoolCode)
}
const pending=(db,school,mode)=>db.prepare("SELECT * FROM dispatches WHERE schoolCode=? AND mode=? AND state='pending'").get(school,mode)
export function checkManual(db,ensure,school){
  ensure(!pending(db,school,'docker'),'该校有正式交付单，请先核对回执或取消交付单',409)
}
function checked(ensure,fn){
  try{return fn()}catch(e){ensure(false,e.message,409)}
}
function original(ctx,row,at){
  const {db,ensure,publicKey}=ctx
  const d=checked(ensure,()=>parseDispatch(row.content,{school:row.schoolCode,sha256:row.sha256,publicKey,now:new Date(at)}))
  ensure(d.id===row.id&&d.month===row.month&&d.serial===row.serial&&d.action===row.action&&d.mode===row.mode&&
    isDeepStrictEqual(d.target,JSON.parse(row.target))&&licenseFile(db,d.serial)===d.license,'交付单与授权原件不一致',409)
  return d
}
export function dispatchFile(ctx,id,allowed){
  const {db,ensure,now,month}=ctx
  const row=typeof id==='string'&&db.prepare('SELECT d.*,c.enabled FROM dispatches d JOIN customers c USING(schoolCode) WHERE d.id=?').get(id)
  ensure(row&&allowed(row.schoolCode),'交付单不存在或无权下载',404)
  ensure(row.enabled&&row.state==='pending'&&row.month===month,'仅可下载当月待交付的文件',409)
  original(ctx,row,now)
  return {schoolCode:row.schoolCode,bytes:Buffer.from(row.content)}
}
function summary(row){
  return {id:row.id,sha256:row.sha256,state:row.state,ticket:row.ticket??0,detail:row.mode+' · '+row.id+' · '+row.state}
}
function issue(ctx,school,d){
  const {db,month,now,publicKey,ensure,validateDelivery}=ctx
  const {schoolCode,action,mode}=d
  ensure(['docker','files_only'].includes(mode)&&['install','adopt','upgrade'].includes(action),'请选择交付模式与操作')
  ensure(d.target&&['verified','signed'].includes(d.target.result),'请导入发行包的 pack 或 verify 结果')
  const {result,...target}=d.target
  checked(ensure,()=>checkTarget(target,schoolCode))
  const current=db.prepare("SELECT contract FROM agreements WHERE schoolCode=? AND ? BETWEEN fromMonth AND toMonth").get(schoolCode,month)
  ensure(current,'本月没有有效合同，请先完成签约或续期',409)
  const grant=db.prepare("SELECT serial FROM issuer_license WHERE schoolCode=? AND month=? AND kind='plan'").get(schoolCode,month)
  ensure(grant,'请先完成本月套餐签发复核',409)
  const old=pending(db,schoolCode,mode)
  if(old?.month===month){
    ensure(old.action===action&&isDeepStrictEqual(JSON.parse(old.target),target),'该校已有同模式的交付单，请先验收或取消',409)
    original(ctx,old,now)
    return summary(old)
  }
  if(old)db.prepare("UPDATE dispatches SET state='cancelled',finishedAt=?,note='跨月补发，旧单失效' WHERE id=?").run(now,old.id)
  if(mode==='docker')validateDelivery({schoolCode,action,...target},true)
  else{
    const prior=db.prepare("SELECT target FROM dispatches WHERE schoolCode=? AND mode='files_only' AND state='accepted' ORDER BY rowid DESC LIMIT 1").get(schoolCode)
    const last=prior&&JSON.parse(prior.target)
    ensure(last?action==='upgrade'&&target.sequence>last.sequence&&target.schema>=last.schema:action!=='upgrade',
      '首次演练请选择安装或登记，后续升级序号须递增且结构版本不可降低',409)
  }
  const id=randomUUID(),serial=grant.serial
  const bytes=encode({format:'campus-dispatch-v1',id,schoolCode,schoolName:school.name,month,contract:current.contract,serial,
    action,mode,target,license:licenseFile(db,serial)})
  const sha256=digest(bytes)
  checked(ensure,()=>parseDispatch(bytes,{school:schoolCode,sha256,publicKey,now:new Date(now)}))
  db.prepare('INSERT INTO dispatches(id,schoolCode,month,serial,action,mode,target,sha256,content,createdAt) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(id,schoolCode,month,serial,action,mode,JSON.stringify(target),sha256,bytes.toString(),now)
  return summary({id,sha256,mode,state:'pending'})
}

export function handleDispatch(ctx,school,action,d){
  const {db,ensure,now,delivery,service,text}=ctx
  if(action==='dispatch')return issue(ctx,school,d)
  const {schoolCode,id}=d
  const row=typeof id==='string'&&db.prepare('SELECT * FROM dispatches WHERE id=? AND schoolCode=?').get(id,schoolCode)
  ensure(row,'未找到本校交付单',404)
  if(action==='serviceDispatch'){
    if(!row.ticket){
      const target=JSON.parse(row.target)
      const title=(row.mode==='files_only'?'演练':'交付')+' #'+target.sequence+' · '+target.release+' · '+row.id
      row.ticket=service({schoolCode,title,note:d.note,priority:d.priority,owner:d.owner}).id
      db.prepare('UPDATE dispatches SET ticket=? WHERE id=?').run(row.ticket,id)
    }
    return {...summary(row),detail:id+' · 工单 #'+row.ticket}
  }
  if(action==='cancelDispatch'){
    ensure(row.state==='pending','仅待验收单可取消',409)
    db.prepare("UPDATE dispatches SET state='cancelled',note=?,finishedAt=? WHERE id=?").run(text(d.note),now,id)
    return summary({...row,state:'cancelled'})
  }
  ensure(action==='acceptDispatch'&&typeof d.receipt==='string','请提供验收回执原件')
  if(row.state==='accepted'){
    ensure(row.receiptHash===d.sha256&&row.receipt===d.receipt,'该单已验收，回执不一致',409)
    return summary(row)
  }
  ensure(row.state==='pending','交付单已取消，请核对最新交付任务',409)
  const ref=original(ctx,row,row.createdAt)
  ensure(ref.schoolName===school.name,'学校名称已变更，请重新核对交付单',409)
  const receipt=checked(ensure,()=>parseAcceptance(d.receipt,d.sha256,ref,row.sha256,row.createdAt,now))
  const backup=receipt.deployment.backup
  let deploymentId=null
  if(row.mode==='docker'){
    const result=delivery({schoolCode,action:row.action,...ref.target,backup,note:'验收回执 · '+row.id},now)
    deploymentId=result.deploymentId
  }
  db.prepare("UPDATE dispatches SET state='accepted',finishedAt=?,receiptHash=?,receipt=?,backup=?,deploymentId=? WHERE id=?")
    .run(now,d.sha256,d.receipt,backup,deploymentId,id)
  return summary({...row,state:'accepted'})
}

export function dispatchView(db,{schools,today,currentMonth:month,tickets,deliveries,role}){
  const scope=JSON.stringify(schools.map(s=>s.schoolCode)),ops=role==='ops'
  const ids='schoolCode IN (SELECT value FROM json_each(?))'
  const dispatches=db.prepare(`SELECT id,schoolCode,action,mode,target,month,serial,sha256,createdAt,state,finishedAt,note,backup,receiptHash,ticket
    FROM dispatches WHERE ${ids} ORDER BY rowid DESC`).all(scope).map(row=>({...row,target:JSON.parse(row.target),ticket:row.ticket??0,
      serial:ops?row.serial:'',state:row.state==='pending'&&row.month<month?'expired':row.state}))
  const end=new Date(month+'-01T00:00:00Z')
  end.setUTCMonth(end.getUTCMonth()+1)
  const next=end.toISOString().slice(0,7),daysLeft=(end.getTime()-Date.parse(today))/86400000-1
  const terms=db.prepare(`SELECT schoolCode,contract,fromMonth,toMonth FROM agreements WHERE ${ids}
    ORDER BY CASE WHEN ? BETWEEN fromMonth AND toMonth THEN 0 WHEN fromMonth>? THEN 1 ELSE 2 END,
      CASE WHEN fromMonth>? THEN fromMonth END, toMonth DESC`).all(scope,month,month,month)
  const plans=db.prepare(`SELECT schoolCode,serial,month FROM issuer_license WHERE ${ids} AND kind='plan' AND month IN (?,?)`).all(scope,month,next)
  function first(rows){
    const map=new Map()
    for(const row of rows)if(!map.has(row.schoolCode))map.set(row.schoolCode,row)
    return map
  }
  const active=first(terms),live=first(deliveries),drills=first(dispatches.filter(d=>d.mode==='files_only'&&d.state==='accepted'))
  const issued=first(plans.filter(p=>p.month===month)),future=first(plans.filter(p=>p.month===next))
  const opened=new Map()
  for(const t of tickets)if(t.state!=='closed')opened.set(t.schoolCode,(opened.get(t.schoolCode)||0)+1)
  const rollout=schools.map(({schoolCode:s})=>{
    const term=active.get(s),current=issued.get(s),later=future.get(s),site=live.get(s)
    const status=!term?'unsigned':term.fromMonth>month?'upcoming':term.toMonth<month?'expired':current?'ready':'missing'
    return {schoolCode:s,status,fromMonth:term?.fromMonth||'',toMonth:term?.toMonth||'',contract:ops&&term?.contract||'',
      serial:ops&&current?.serial||'',daysLeft:current?daysLeft:0,hasNext:!!later,nextSerial:ops&&later?.serial||'',
      sequence:site?.sequence||0,release:site?.release||'',drillSequence:drills.get(s)?.target.sequence||0,openTickets:opened.get(s)||0}
  })
  return {rollout,dispatches}
}
