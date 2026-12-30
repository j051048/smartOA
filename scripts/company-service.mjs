// Explicit customer-facing projection. No internal case notes, employee directory or private delivery files.
import {randomBytes,createHash} from 'node:crypto'
import {canSee} from './company-staff.mjs'
import {reportView,syncAlerts} from './company-reports.mjs'
import {beijingMonth} from './delivery-format.mjs'
const hash=s=>createHash('sha256').update(s).digest('hex')
const positive=n=>Number.isSafeInteger(n)&&n>0
const iso=ms=>new Date(ms).toISOString()
const time=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&iso(Date.parse(s))===s
const shape=(d,keys)=>d&&typeof d==='object'&&!Array.isArray(d)&&Object.keys(d).length===keys.length&&keys.every(k=>Object.hasOwn(d,k))
export const containsServiceSecret=s=>/sk_(?:svc|oa|ops)_|sk-[a-z0-9_-]{12,}|Bearer\s|webhook\/send\?key=|-----BEGIN .*PRIVATE KEY|(?:password|secret|token|api[_-]?key|口令|密码|密钥)\s*[:=：]\s*\S/iu.test(s)
const clean=(s,n,optional=false)=>typeof s==='string'&&(optional||s.trim())&&s.length<=n&&
  !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(s)&&!containsServiceSecret(s)
const defaultFields=['schoolCode','action']
const actions={create:['title','priority','text'],reply:['id','version','text'],rate:['id','version','rating','comment'],
  approve:['id','note','startsAt'],deny:['id','note'],revoke:['id','note']}
const pointPattern=/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/
const units=s=>{const [n,f='']=s.split('.');return BigInt(n)*1000000n+BigInt(f.padEnd(6,'0'))}
export function initService(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS service_accounts(
      schoolCode TEXT PRIMARY KEY REFERENCES customers,version INTEGER NOT NULL,keyHash TEXT UNIQUE,keyHint TEXT NOT NULL,updatedAt TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS service_points(
      schoolCode TEXT PRIMARY KEY REFERENCES service_accounts,month TEXT NOT NULL,quota TEXT NOT NULL,
      available TEXT NOT NULL,low INTEGER NOT NULL,observedAt TEXT NOT NULL,receivedAt TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS service_cases(
      id INTEGER PRIMARY KEY REFERENCES cases,schoolCode TEXT NOT NULL REFERENCES service_accounts,
      state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','working','resolved','closed')),
      version INTEGER NOT NULL DEFAULT 1,updatedAt TEXT NOT NULL,rating INTEGER NOT NULL DEFAULT 0,comment TEXT NOT NULL DEFAULT '',
      CHECK((state='closed' AND rating BETWEEN 1 AND 5) OR (state<>'closed' AND rating=0))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS service_cases_list ON service_cases(schoolCode,updatedAt DESC,id DESC);
    CREATE TABLE IF NOT EXISTS service_messages(
      id INTEGER PRIMARY KEY,ticket INTEGER NOT NULL REFERENCES service_cases,side TEXT NOT NULL CHECK(side IN ('school','company')),
      text TEXT NOT NULL,createdAt TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS service_thread ON service_messages(ticket,id);
    CREATE TABLE IF NOT EXISTS service_requests(
      schoolCode TEXT NOT NULL REFERENCES service_accounts,requestId TEXT NOT NULL,contentHash TEXT NOT NULL,
      action TEXT NOT NULL,target INTEGER NOT NULL,createdAt TEXT NOT NULL,PRIMARY KEY(schoolCode,requestId)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS service_consents(
      grantId INTEGER PRIMARY KEY REFERENCES remote_grants,dispatchId TEXT NOT NULL,release TEXT NOT NULL,sequence INTEGER NOT NULL,
      mode TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',startsAt TEXT NOT NULL DEFAULT '',endsAt TEXT NOT NULL DEFAULT '',
      decisionNote TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS service_final BEFORE UPDATE ON service_cases WHEN OLD.state='closed'
      BEGIN SELECT RAISE(ABORT,'final service rating'); END;
  `)
  for(const name of ['service_messages','service_requests'])for(const verb of ['UPDATE','DELETE'])
    db.exec(`CREATE TRIGGER IF NOT EXISTS immutable_${name}_${verb} BEFORE ${verb} ON ${name}
      BEGIN SELECT RAISE(ABORT,'immutable service history'); END;`)
}
export function consentView(c,g){
  if(!c)return null
  const {dispatchId,release,sequence,mode,startsAt,endsAt,decisionNote}=c
  const state=['used','revoked','denied','expired'].includes(g.state)?g.state:c.state
  return {state,startsAt,endsAt,decisionNote,dispatchId,release,sequence,mode}
}
export function createService({db,transaction,ensure,remote,clock=()=>new Date(),directory,record}){
  const get=(sql,...args)=>db.prepare(sql).get(...args)
  const all=(sql,...args)=>db.prepare(sql).all(...args)
  const run=(sql,...args)=>db.prepare(sql).run(...args)
  const account=s=>get('SELECT * FROM service_accounts WHERE schoolCode=?',s)
  const ticket=(s,id)=>get('SELECT * FROM service_cases WHERE schoolCode=? AND id=?',s,id)
  function employee(ref,s){
    const me=directory.identify(ref)
    ensure(typeof s==='string'&&['ops','support'].includes(me.role)&&canSee(me,s),'无权办理该校服务',403)
    ensure(get('SELECT 1 FROM customers WHERE schoolCode=?',s),'学校不存在',404)
    return me
  }
  function disable(s,now){
    if(!account(s)?.keyHash)return
    run('UPDATE service_accounts SET keyHash=NULL,version=version+1,updatedAt=? WHERE schoolCode=?',now,s)
    run('DELETE FROM service_points WHERE schoolCode=?',s)
    remote.revokeSchool(s,now)
  }
  function reset(now){
    for(const {schoolCode} of all('SELECT schoolCode FROM service_accounts WHERE keyHash IS NOT NULL'))disable(schoolCode,now)
  }
  function issue(d,now){
    const s=d.schoolCode,r=account(s)
    ensure(shape(d,[...defaultFields,'version','note'])&&clean(d.note,240),'请填写办理依据，不得包含凭据')
    ensure((r?.version??0)===d.version&&(d.action==='issue'?!r?.keyHash:!!r?.keyHash),'接入状态已变化，请刷新后办理',409)
    if(d.action==='disable'){disable(s,now);return {ok:true}}
    remote.revokeSchool(s,now)
    const secret='sk_svc_'+randomBytes(32).toString('base64url')
    run(`INSERT INTO service_accounts VALUES(?,?,?,?,?) ON CONFLICT(schoolCode) DO UPDATE SET
      keyHash=excluded.keyHash,keyHint=excluded.keyHint,version=excluded.version,updatedAt=excluded.updatedAt`,
      s,d.version+1,hash(secret),secret.slice(0,13)+'…'+secret.slice(-4),now)
    return {ok:true,secret}
  }
  function event(id,role,state,note,now){
    run('INSERT INTO case_events(ticket,role,state,note,createdAt) VALUES(?,?,?,?,?)',id,role,state,note,now)
  }
  function message(id,side,text,now){
    run('INSERT INTO service_messages(ticket,side,text,createdAt) VALUES(?,?,?,?)',id,side,text.trim(),now)
  }
  function create(d,now){
    ensure(clean(d.title,100)&&!/[\n\t]/.test(d.title)&&clean(d.text,500)&&['normal','high'].includes(d.priority),'请检查工单标题、内容及优先级')
    const s=d.schoolCode
    ensure(get("SELECT COUNT(*) AS n FROM cases WHERE schoolCode=? AND createdAt>=?",s,iso(Date.parse(now)-60000)).n<30,'请稍后提交',429)
    const id=run("INSERT INTO cases(schoolCode,title,priority,owner,note,createdAt) VALUES(?,?,?,'售后服务组','校方提交，详见客户对话',?)",
      s,d.title.trim(),d.priority,now).lastInsertRowid
    run('INSERT INTO service_cases(id,schoolCode,updatedAt) VALUES(?,?,?)',id,s,now)
    event(id,'support','open','学校已提交服务请求',now)
    message(id,'school',d.text,now)
    return id
  }
  function communicate(d,me,now){
    const {schoolCode:s,id,action:a}=d
    ensure(positive(id)&&positive(d.version),'请检查工单编号和版本')
    const r=ticket(s,id)
    ensure(r,'学校工单不存在',404)
    ensure(r.version===d.version&&r.state!=='closed','工单已更新，请刷新',409)
    const rate=a==='rate',done=a==='resolve'
    ensure(!me||r.state!=='resolved','等待校方确认结果',409)
    if(rate){
      ensure(r.state==='resolved','请先由公司提交处理结果',409)
      ensure(Number.isInteger(d.rating)&&d.rating>=1&&d.rating<=5&&clean(d.comment,240,true),'请检查评分和评价内容')
    }else ensure(clean(d.text,500),'请填写不含凭据的沟通内容')
    if(rate||done)remote.closeTicket(s,id,now)
    const state=rate?'closed':done?'resolved':'working'
    run('UPDATE service_cases SET version=version+1,state=?,updatedAt=?,rating=?,comment=? WHERE id=?',
      state,now,rate?d.rating:0,rate?d.comment.trim():'',id)
    if(!rate)message(id,me?'company':'school',d.text,now)
    if(me)run('UPDATE cases SET owner=? WHERE id=?',me.name,id)
    const note=rate?'校方确认结单 · '+d.rating+' 星':done?'已提交处理结果，待校方确认':me?'已公开回复校方':
      r.state==='resolved'?'学校要求继续处理':'校方补充说明'
    event(id,me?.role??'support',rate?'closed':'working',note,now)
    return id
  }
  function action(ref,d){
    return transaction(()=>{
      const now=clock().toISOString(),s=d?.schoolCode,a=d?.action
      const me=employee(ref,s)
      ensure(get('SELECT enabled FROM customers WHERE schoolCode=?',s).enabled||a==='disable','学校已停用',409)
      if(['issue','rotate','disable'].includes(a)){
        ensure(me.role==='ops','仅运营可管理服务接入凭据',403)
        const result=issue(d,now)
        record(me,'service',s,({issue:'签发',rotate:'轮换',disable:'停用'})[a]+'服务凭据 · '+d.note,now)
        return result
      }
      ensure(['reply','resolve'].includes(a)&&shape(d,[...defaultFields,'id','version','text']),'请检查办理字段')
      ensure(account(s)?.keyHash,'学校服务凭据已停用',409)
      const id=communicate(d,me,now)
      record(me,'service',s,(a==='reply'?'公开回复':'提交处理结果')+' · #'+id,now)
      return {ok:true,id}
    })
  }
  function list(s,page,size,id){
    ensure(positive(page)&&page<=1000000&&(id==null||positive(id)),'请核对页码或工单编号')
    const where=' WHERE v.schoolCode=?'+(id==null?'':' AND v.id=?')
    const args=id==null?[s]:[s,id]
    const total=get('SELECT count(*) n FROM service_cases v'+where,...args).n
    if(id!=null)ensure(total,'工单不在本校',404)
    const tickets=all(`SELECT v.id,c.title,c.priority,v.state,v.version,c.createdAt,v.updatedAt,v.rating,v.comment
      FROM service_cases v JOIN cases c ON c.id=v.id`+where+' ORDER BY v.updatedAt DESC,v.id DESC LIMIT ? OFFSET ?',
      ...args,size,id==null?(page-1)*size:0)
    for(const r of tickets){
      r.messages=all(`SELECT side,text,createdAt FROM service_messages WHERE ticket=? AND
        (id=(SELECT MIN(id) FROM service_messages WHERE ticket=?) OR id IN
        (SELECT id FROM service_messages WHERE ticket=? ORDER BY id DESC LIMIT 24)) ORDER BY id`,r.id,r.id,r.id)
    }
    return {schoolCode:s,page,size,total,tickets}
  }
  function report(ref,s,page=1,id=null){
    return transaction(()=>{
      const me=employee(ref,s)
      const a=account(s)
      return {...list(s,page,12,id),now:clock().toISOString(),version:a?.version??0,enrolled:!!a,
        keyActive:!!a?.keyHash,keyHint:me.role==='ops'?(a?.keyHint??''):''}
    },false)
  }
  function decide(d,now){
    const {schoolCode:s,id,action:a,note}=d
    ensure(positive(id)&&clean(note,240),'请核对授权编号和校方意见')
    const g=get(`SELECT g.*,c.state decision FROM remote_grants g JOIN service_consents c ON g.id=c.grantId
      WHERE g.id=? AND g.schoolCode=?`,id,s)
    ensure(g,'未找到该校授权',404)
    const revoke=a==='revoke'
    ensure(['open','working'].includes(ticket(s,g.ticket)?.state)&&g.expiresAt>now&&
      (revoke?['pending','active'].includes(g.state)&&g.decision==='approved':g.state==='pending'&&g.decision==='pending'),
      '授权已变更或已开工，请刷新',409)
    if(a==='approve'){
      const start=d.startsAt===''?now:d.startsAt
      ensure(time(start)&&Date.parse(start)>=Date.parse(now)-60000&&Date.parse(start)<=Date.parse(now)+7*86400000,
        '请选择七天内的维护时间')
      const from=start>now?start:now,end=iso(Date.parse(from)+g.minutes*60000)
      const consent=get('SELECT * FROM service_consents WHERE grantId=?',id)
      if(g.scope==='upgrade')ensure(get("SELECT 1 FROM dispatches WHERE schoolCode=? AND id=? AND state='pending' AND month=?",
        s,consent.dispatchId,beijingMonth(new Date(Date.parse(end)-1))),'交付单失效或维护窗口跨账期',409)
      run("UPDATE service_consents SET state='approved',startsAt=?,endsAt=?,decisionNote=? WHERE grantId=?",from,end,note.trim(),id)
      run('UPDATE remote_grants SET expiresAt=? WHERE id=?',end,id)
    }else{
      const state=revoke?'revoked':'denied'
      run('UPDATE service_consents SET state=?,decisionNote=? WHERE grantId=?',state,note.trim(),id)
      remote.endGrant(g,state,now,revoke?'校方已撤回':'校方已拒绝')
    }
    const detail={approve:'同意申请',deny:'拒绝申请',revoke:'撤回许可'}[a]
    run(`INSERT INTO remote_audit(schoolCode,actor,action,detail,createdAt) VALUES(?,'学校管理员',?,?,?)`,
      s,'校方'+detail,'授权 #'+id+' · 工单 #'+g.ticket,now)
    return id
  }
  function view(d,now){
    const s=d.schoolCode,p=d.points,month=beijingMonth(new Date(now))
    ensure(shape(d,[...defaultFields,'page',...(p===undefined?[]:['points'])]),'请求格式不正确')
    if(p!==undefined)balance(s,p,month,now)
    return board(s,d.page,month,now)
  }
  function balance(s,p,month,now){
      ensure(shape(p,['month','quota','available','observedAt'])&&p.month===month&&
        time(p.observedAt)&&Math.abs(Date.parse(now)-Date.parse(p.observedAt))<=120000&&
        [p.quota,p.available].every(v=>typeof v==='string'&&pointPattern.test(v))&&units(p.available)<=units(p.quota),'积分摘要无效')
      const low=units(p.available)*10n<=units(p.quota)
      run(`INSERT INTO service_points VALUES(?,?,?,?,?,?,?) ON CONFLICT(schoolCode) DO UPDATE SET month=excluded.month,
        quota=excluded.quota,available=excluded.available,low=excluded.low,observedAt=excluded.observedAt,
        receivedAt=excluded.receivedAt WHERE excluded.observedAt>service_points.observedAt`,
        s,month,p.quota,p.available,+low,p.observedAt,now)
  }
  function board(s,page,month,now){
    const points=get('SELECT month,quota,available,observedAt,low FROM service_points WHERE schoolCode=? AND month=?',s,month)
    if(points)points.low=!!points.low
    const today=iso(Date.parse(now)+28800000).slice(0,10)
    syncAlerts(db,today,now)
    const renewals=reportView(db,{today,username:'school',schools:[s]}).alerts.map(({toMonth,daysLeft,stage})=>({toMonth,daysLeft,stage}))
    remote.sweepInside(now)
    const grants=all(`SELECT g.id,g.ticket,k.title,g.requester,g.requestedBy operator,g.scope,g.minutes,g.reason,g.state,g.createdAt,g.expiresAt,
        c.decisionNote,c.startsAt,c.endsAt,c.dispatchId,c.release,c.sequence,c.mode,c.state decision
        FROM remote_grants g JOIN service_consents c ON g.id=c.grantId JOIN cases k ON k.id=g.ticket WHERE g.schoolCode=?
        ORDER BY g.state IN ('pending','active') DESC,g.id DESC LIMIT 50`,s).map(({decision,...g})=>({
          ...g,state:['pending','active'].includes(g.state)?decision:g.state}))
    return {...list(s,page,8),now,month,grants,renewals,points:points??null}
  }
  function school(secret,d){
    return transaction(()=>{
      const now=clock().toISOString()
      const accountRow=typeof secret==='string'&&/^sk_svc_[A-Za-z0-9_-]{43}$/.test(secret)&&get(`SELECT a.schoolCode FROM service_accounts a
        JOIN customers c USING(schoolCode) WHERE c.enabled=1 AND a.keyHash=?`,hash(secret))
      ensure(accountRow,'无效服务凭据',401)
      const {schoolCode:s,action:a,requestId}=d??{}
      ensure(s===accountRow.schoolCode,'学校不匹配',403)
      if(a==='view')return view(d,now)
      if(a==='balance'){
        ensure(shape(d,[...defaultFields,'points']),'仅支持积分摘要')
        balance(s,d.points,beijingMonth(new Date(now)),now)
        return {ok:true,id:1}
      }
      ensure(typeof a==='string'&&Object.hasOwn(actions,a)&&shape(d,[...defaultFields,'requestId',...actions[a]])&&
        typeof requestId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId),
        '请核对请求编号和字段')
      const fingerprint=hash(JSON.stringify(d,Object.keys(d).sort()))
      const old=get('SELECT * FROM service_requests WHERE schoolCode=? AND requestId=?',s,requestId)
      if(old){
        ensure(old.contentHash===fingerprint,'请求编号已用于其他内容',409)
        return {ok:true,id:old.target}
      }
      const id=a==='create'?create(d,now):['reply','rate'].includes(a)?communicate(d,null,now):decide(d,now)
      run('INSERT INTO service_requests VALUES(?,?,?,?,?,?)',s,requestId,fingerprint,a,id,now)
      return {ok:true,id}
    })
  }
  return {action,report,school,disable,reset}
}
