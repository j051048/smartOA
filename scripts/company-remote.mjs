// School-initiated, structured heartbeat and two-phase delivery. Never accept commands or local paths.
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {consentView,containsServiceSecret} from './company-service.mjs'
import {canSee} from './company-staff.mjs'
import {beijingMonth,checkDeployment,parseDispatch,validPerformance} from './delivery-format.mjs'
const hash=s=>createHash('sha256').update(s).digest('hex')
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k))
const validId=id=>Number.isSafeInteger(id)&&id>0
const iso=ms=>new Date(ms).toISOString()
const time=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&iso(Date.parse(s))===s
const components=['api','database','backup','ai']
const names={api:'学校服务',database:'数据库',backup:'备份',ai:'AI 网关',disk:'磁盘余量',offline:'心跳中断',upgrade:'升级异常'}
const labels={issue:'签发监控凭据',rotate:'轮换监控凭据',disable:'停用监控凭据',ack:'确认告警',resolve:'核销升级告警',
  ticket:'告警转工单',request:'申请限时授权',approve:'批准授权',deny:'拒绝授权',revoke:'撤销授权',queue:'派发升级',cancel:'取消升级'}
const states={success:['applied'],rolled_back:['restored'],failed:['not_staged','preflight','incompatible','upgrade_failed'],
  manual:['interrupted','incompatible','upgrade_failed','rollback_failed']}
const idFields={issue:['version'],rotate:['version'],disable:['version'],request:['ticket','scope','minutes'],
  queue:['grantId','dispatchId'],ticket:['id','owner']}
const at=ms=>iso(Date.parse(ms)+180000)
// Shared read-only projection. A business report must not sweep jobs or change alert state.
export function remoteFleet(db,me,now){
  if(!['ops','support'].includes(me.role))return []
  return db.prepare(`SELECT c.schoolCode,c.name,r.keyHash IS NOT NULL AS linked,r.lastSeen,r.since,
      (SELECT count(*) FROM remote_alerts a WHERE a.schoolCode=c.schoolCode AND a.state<>'resolved') openAlerts
      FROM customers c LEFT JOIN remote_sites r USING(schoolCode) ORDER BY c.name`).all()
    .filter(r=>canSee(me,r.schoolCode)).map(r=>{
      const {schoolCode,name,openAlerts}=r,lastSeen=r.lastSeen||''
      const status=!r.linked?'unbound':at(lastSeen||r.since)<=now?'offline':!lastSeen?'waiting':openAlerts?'warning':'online'
      return {schoolCode,name,lastSeen,status,openAlerts}
    })
}
export function initRemote(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS remote_sites(
      schoolCode TEXT PRIMARY KEY REFERENCES customers,version INTEGER NOT NULL,keyHash TEXT UNIQUE,
      keyHint TEXT NOT NULL,since TEXT NOT NULL,lastSeen TEXT NOT NULL DEFAULT '',sequence INTEGER NOT NULL DEFAULT 0,
      health TEXT NOT NULL DEFAULT '',allowUpgrade INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS remote_alerts(
      id INTEGER PRIMARY KEY,schoolCode TEXT NOT NULL REFERENCES customers,kind TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open',openedAt TEXT NOT NULL,updatedAt TEXT NOT NULL,
      owner TEXT NOT NULL DEFAULT '',note TEXT NOT NULL DEFAULT '',ticket INTEGER REFERENCES cases
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS remote_active_alert ON remote_alerts(schoolCode,kind) WHERE state<>'resolved';
    CREATE TABLE IF NOT EXISTS remote_grants(
      id INTEGER PRIMARY KEY,schoolCode TEXT NOT NULL REFERENCES customers,ticket INTEGER NOT NULL REFERENCES cases,
      scope TEXT NOT NULL,minutes INTEGER NOT NULL,requestedBy TEXT NOT NULL REFERENCES employees,requester TEXT NOT NULL,
      userVersion INTEGER NOT NULL,approver TEXT NOT NULL DEFAULT '',approvedBy TEXT NOT NULL DEFAULT '',approverVersion INTEGER,
      state TEXT NOT NULL DEFAULT 'pending',reason TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,expiresAt TEXT NOT NULL
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS remote_open_grant ON remote_grants(schoolCode,requestedBy,scope)
      WHERE state IN ('active','pending');
    CREATE TABLE IF NOT EXISTS remote_jobs(
      id TEXT PRIMARY KEY,schoolCode TEXT NOT NULL REFERENCES customers,grantId INTEGER NOT NULL UNIQUE REFERENCES remote_grants,
      ticket INTEGER NOT NULL REFERENCES cases,dispatchId TEXT NOT NULL REFERENCES dispatches,
      mode TEXT NOT NULL,target TEXT NOT NULL,operator TEXT NOT NULL,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL,
      expiresAt TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'queued',code TEXT NOT NULL DEFAULT '',
      tokenHash TEXT,proof TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS remote_single_job ON remote_jobs(schoolCode) WHERE state IN ('queued','offered','running');
    CREATE INDEX IF NOT EXISTS remote_site_jobs ON remote_jobs(schoolCode,createdAt);
    CREATE TABLE IF NOT EXISTS remote_late_results(
      jobId TEXT PRIMARY KEY REFERENCES remote_jobs, status TEXT NOT NULL,code TEXT NOT NULL,
      proof TEXT NOT NULL,receivedAt TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS remote_audit(
      id INTEGER PRIMARY KEY,schoolCode TEXT NOT NULL REFERENCES customers,actor TEXT NOT NULL,
      action TEXT NOT NULL,detail TEXT NOT NULL,createdAt TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS remote_log ON remote_audit(schoolCode,id);
    CREATE TRIGGER IF NOT EXISTS remote_audit_no_update BEFORE UPDATE ON remote_audit
      BEGIN SELECT RAISE(ABORT,'immutable remote audit'); END;
    CREATE TRIGGER IF NOT EXISTS remote_audit_no_delete BEFORE DELETE ON remote_audit
      BEGIN SELECT RAISE(ABORT,'immutable remote audit'); END;
    CREATE TRIGGER IF NOT EXISTS remote_job_final BEFORE UPDATE ON remote_jobs
      WHEN OLD.state NOT IN ('queued','offered','running') BEGIN SELECT RAISE(ABORT,'final remote result'); END;
  `)
}
function checkedHealth(h){
  const extended=h!=null&&Object.hasOwn(h,'performance')
  return exact(h,[...components,'diskFreePercent','release','revision','schema',...(extended?['performance']:[])])&&
    (!extended||validPerformance(h.performance))&&
    components.every(c=>['ok','warn','down','unknown'].includes(h[c]))&&
    (h.diskFreePercent===null||Number.isInteger(h.diskFreePercent)&&h.diskFreePercent>=0&&h.diskFreePercent<=100)&&
    typeof h.release==='string'&&(!h.release||/^\d{1,6}\.\d{1,6}\.\d{1,6}(-rc\.\d{1,6})?$/.test(h.release))&&
    typeof h.revision==='string'&&(!h.revision||/^[a-f0-9]{40}$/.test(h.revision))&&
    Number.isInteger(h.schema)&&h.schema>=0&&h.schema<=1000000
}
export function createRemote({db,publicKey,ensure,transaction,clock=()=>new Date(),directory,record,service}){
  const one=(sql,...args)=>db.prepare(sql).get(...args)
  const all=(sql,...args)=>db.prepare(sql).all(...args)
  const run=(sql,...args)=>db.prepare(sql).run(...args)
  const site=s=>one('SELECT * FROM remote_sites WHERE schoolCode=?',s)
  const grant=id=>one('SELECT * FROM remote_grants WHERE id=?',id)
  const ticketOpen=(s,id)=>one(`SELECT state FROM case_events e JOIN cases c ON c.id=e.ticket
    WHERE e.ticket=? AND c.schoolCode=? ORDER BY e.id DESC LIMIT 1`,id,s)?.state!=='closed'&&
    !!one('SELECT 1 FROM cases WHERE id=? AND schoolCode=?',id,s)
  function audit(s,now,action,detail,actor='系统'){
    run('INSERT INTO remote_audit(schoolCode,actor,action,detail,createdAt) VALUES(?,?,?,?,?)',s,actor,action,detail,now)
  }
  function mark(s,kind,bad,now){
    const prior=one("SELECT id FROM remote_alerts WHERE schoolCode=? AND kind=? AND state<>'resolved'",s,kind)
    if(bad&&!prior){
      const id=run('INSERT INTO remote_alerts(schoolCode,kind,openedAt,updatedAt) VALUES(?,?,?,?)',s,kind,now,now).lastInsertRowid
      audit(s,now,'触发告警','#'+id+' · '+names[kind])
    }else if(!bad&&prior){
      run("UPDATE remote_alerts SET state='resolved',updatedAt=? WHERE id=?",now,prior.id)
      audit(s,now,'结束告警','#'+prior.id+' · '+names[kind])
    }
  }
  function outcome(job,state,code,now,proof=''){
    const s=job.schoolCode
    run('UPDATE remote_jobs SET state=?,code=?,proof=?,updatedAt=? WHERE id=?',state,code,proof,now,job.id)
    const label={success:'升级完成，待学校验收',rolled_back:'升级失败，已恢复原版本',manual:'升级需现场核查',
      failed:'升级未完成',cancelled:'升级任务已取消'}[state]
    audit(s,now,label,job.id+' · '+code+' · 工单 #'+job.ticket)
    if(state!=='success'&&state!=='cancelled')mark(s,'upgrade',true,now)
    if(ticketOpen(s,job.ticket))run(`INSERT INTO case_events(ticket,role,state,note,createdAt) VALUES(?,'support','working',?,?)`,
      job.ticket,'系统回报 · '+label+' · '+job.id+' · '+code,now)
  }
  function endGrant(g,state,now,note){
    run('UPDATE remote_grants SET state=?,note=? WHERE id=?',state,note,g.id)
    const job=one("SELECT * FROM remote_jobs WHERE grantId=? AND state IN ('queued','offered')",g.id)
    if(job)outcome(job,'cancelled',state==='expired'?'expired':'revoked',now)
    audit(g.schoolCode,now,state==='expired'?'授权到期':'授权结束','#'+g.id+' · '+g.requestedBy+' · '+note)
  }
  function revoke(where,args,now){
    for(const g of all("SELECT * FROM remote_grants WHERE state IN ('pending','active') AND "+where,...args))
      endGrant(g,'revoked',now,'员工、凭据、学校或工单状态已变更')
  }
  const revokePerson=(u,now)=>revoke('(requestedBy=? OR approvedBy=?)',[u,u],now)
  function closeTicket(s,id,now){
    ensure(!one("SELECT 1 FROM remote_jobs WHERE schoolCode=? AND ticket=? AND state='running'",s,id),'升级执行中，暂不能关闭关联工单',409)
    revoke('schoolCode=? AND ticket=?',[s,id],now)
  }
  function checkDispatch(s,id,action,receipt){
    ensure(typeof id==='string','交付单无效')
    const j=one('SELECT * FROM remote_jobs WHERE schoolCode=? AND dispatchId=? ORDER BY rowid DESC LIMIT 1',s,id)
    if(!j)return
    ensure(!['queued','offered','running'].includes(j.state),'请先核实在途升级结果或撤销待执行任务',409)
    if(action!=='acceptDispatch'||j.state==='cancelled')return
    const late=one('SELECT * FROM remote_late_results WHERE jobId=?',j.id)
    if(late)ensure(!one("SELECT 1 FROM remote_alerts WHERE schoolCode=? AND kind='upgrade' AND state<>'resolved'",s),
      '请先人工核实迟到的回执并解除升级告警',409)
    ensure((late?.status??j.state)==='success','本次远程升级未确认成功，请先核查现场并重新安排交付',409)
    let proof
    try{proof=JSON.parse(receipt).deployment}catch{}
    ensure(isDeepStrictEqual(proof,JSON.parse(late?.proof??j.proof)),'校方验收与远程执行证明不一致',409)
  }
  function disable(s,now){
    revoke('schoolCode=?',[s],now)
    const changed=run(`UPDATE remote_sites SET keyHash=NULL,version=version+1,allowUpgrade=0 WHERE schoolCode=? AND keyHash IS NOT NULL`,s)
    if(changed.changes)audit(s,now,'撤销接入','原凭据已失效')
    for(const kind of [...components,'disk','offline'])mark(s,kind,false,now)
    for(const job of all("SELECT * FROM remote_jobs WHERE schoolCode=? AND state='running'",s))outcome(job,'manual','interrupted',now)
  }
  function reset(now,restored){
    revoke('1',[],now)
    if(restored)for(const row of all('SELECT schoolCode FROM remote_sites WHERE keyHash IS NOT NULL'))disable(row.schoolCode,now)
  }
  function sweepInside(now){
    for(const g of all("SELECT * FROM remote_grants WHERE state IN ('pending','active') AND expiresAt<=?",now))
      endGrant(g,'expired',now,'超出有效期')
    for(const j of all("SELECT * FROM remote_jobs WHERE state='running' AND updatedAt<=?",iso(Date.parse(now)-7200000)))
      outcome(j,'manual','interrupted',now)
    for(const r of all("SELECT schoolCode FROM remote_sites WHERE keyHash IS NOT NULL AND coalesce(nullif(lastSeen,''),since)<=?",iso(Date.parse(now)-180000)))
      mark(r.schoolCode,'offline',true,now)
  }
  const sweep=()=>transaction(()=>sweepInside(clock().toISOString()))
  const account=s=>one('SELECT keyHash FROM service_accounts WHERE schoolCode=?',s)
  const consent=id=>one('SELECT * FROM service_consents WHERE grantId=?',id)
  function current(g,now,planned=false){
    if(!g||g.state!=='active'||g.expiresAt<=now||!ticketOpen(g.schoolCode,g.ticket))return false
    const serviceAccount=account(g.schoolCode)
    if(serviceAccount){
      const c=consent(g.id)
      if(!serviceAccount.keyHash||c?.state!=='approved'||(!planned&&c.startsAt>now)||c.endsAt<=now)return false
    }
    return [[g.requestedBy,g.userVersion,'support'],[g.approvedBy,g.approverVersion,'ops']].every(([user,v,role])=>{
      const row=one('SELECT * FROM employees WHERE username=? AND version=? AND role=? AND enabled=1 AND mustChange=0',user,v,role)
      return row&&(row.allSchools||JSON.parse(row.schoolCodes).includes(g.schoolCode))
    })
  }
  function dispatch(s,id,now){
    const row=one("SELECT * FROM dispatches WHERE schoolCode=? AND id=? AND action='upgrade' AND state='pending'",s,id)
    if(!row||row.month!==beijingMonth(new Date(now)))return null
    try{
      const d=parseDispatch(row.content,{school:s,sha256:row.sha256,publicKey,now:new Date(now)})
      if(d.id===id&&d.action==='upgrade'&&d.mode===row.mode&&isDeepStrictEqual(d.target,JSON.parse(row.target)))return {...d,sha256:row.sha256}
    }catch{}
    return null
  }
  function receive(s,result,now){
    const success=result?.status==='success'
    ensure(exact(result,['jobId','token','status','code',...(success?['proof']:[])])&&
      typeof result.jobId==='string'&&typeof result.token==='string'&&typeof result.status==='string'&&
      (result.status==='started'?result.code==='ready':Object.hasOwn(states,result.status)&&states[result.status].includes(result.code)),
      '任务回执格式无效')
    const job=one('SELECT * FROM remote_jobs WHERE schoolCode=? AND id=? AND tokenHash=?',s,result.jobId,hash(result.token))
    if(!job)return 'rejected'
    const {status,code}=result
    if(status==='started'){
      if(job.state!=='offered')return 'rejected'
      const g=grant(job.grantId)
      if(!current(g,now)||!dispatch(s,job.dispatchId,now)){
        if(g.state==='active')endGrant(g,'revoked',now,'交付单或授权已失效')
        return 'rejected'
      }
      run("UPDATE remote_jobs SET state='running',code='ready',updatedAt=? WHERE id=?",now,job.id)
      run("UPDATE remote_grants SET state='used' WHERE id=?",g.id)
      audit(s,now,'校方开始升级',job.id+' · '+job.operator+' · 授权 #'+g.id)
      return 'accepted'
    }
    // Lost delivery acknowledgements may be resent, but a start can only be acknowledged once.
    const late=job.state==='manual'&&job.code==='interrupted'
    if(!late&&!['offered','running'].includes(job.state)){
      if(job.state==='cancelled'&&['failed','manual'].includes(status))return 'accepted'
      return job.state===status&&job.code===code&&(!success||isDeepStrictEqual(result.proof,JSON.parse(job.proof)))?'accepted':'rejected'
    }
    if(job.state==='offered'){
      if(!['failed','manual'].includes(status))return 'rejected'
      run("UPDATE remote_grants SET state='used' WHERE id=? AND state='active'",job.grantId)
    }
    if(success){
      const handoff=one('SELECT content,sha256 FROM dispatches WHERE schoolCode=? AND id=?',s,job.dispatchId)
      try{checkDeployment(result.proof,JSON.parse(handoff.content),handoff.sha256)}
      catch{ensure(false,'部署证明不匹配',409)}
      const deployedAt=Date.parse(result.proof.deployedAt)
      ensure(deployedAt>=Date.parse(job.createdAt)-300000&&deployedAt<=Date.parse(now)+300000,'请核实部署时间',409)
    }
    if(late){
      // Preserve both the timeout and the delayed receipt. Never re-open a job or rerun the upgrade.
      const existing=one('SELECT * FROM remote_late_results WHERE jobId=?',job.id)
      if(existing)return existing.status===status&&existing.code===code&&
        (!success||isDeepStrictEqual(result.proof,JSON.parse(existing.proof)))?'accepted':'rejected'
      run('INSERT INTO remote_late_results VALUES(?,?,?,?,?)',job.id,status,code,success?JSON.stringify(result.proof):'',now)
      mark(s,'upgrade',true,now)
      const message=job.id+' · '+({success:'校方报告成功',failed:'校方报告失败',manual:'需人工介入',rolled_back:'校方已回退'})[status]
      audit(s,now,'迟到回执待复核',message)
      if(ticketOpen(s,job.ticket))run("INSERT INTO case_events(ticket,role,state,note,createdAt) VALUES(?,'support','working',?,?)",
        job.ticket,'迟到回执待复核 · '+message,now)
      return 'accepted'
    }
    outcome(job,status,code,now,success?JSON.stringify(result.proof):'')
    return 'accepted'
  }
  function offer(s,now){
    const job=one("SELECT * FROM remote_jobs WHERE schoolCode=? AND state IN ('queued','offered')",s)
    if(!job)return null
    const g=grant(job.grantId),d=dispatch(s,job.dispatchId,now)
    if(!current(g,now)||!d){
      endGrant(g,'revoked',now,'交付单或操作人已失效')
      return null
    }
    // Replace a lost offer's one-time nonce. No token is ever reissued for a running job.
    const token=randomUUID()
    run("UPDATE remote_jobs SET state='offered',tokenHash=?,updatedAt=? WHERE id=?",hash(token),now,job.id)
    if(job.state==='queued')audit(s,now,'交付校方预检',job.id+' · '+job.operator)
    return {id:job.id,token,dispatchId:d.id,sha256:d.sha256,mode:d.mode,target:d.target,expiresAt:g.expiresAt,operator:g.requestedBy}
  }
  function sync(secret,d){
    return transaction(()=>{
      const now=clock().toISOString()
      const auth=typeof secret==='string'&&/^sk_ops_[A-Za-z0-9_-]{43}$/.test(secret)&&one(
        'SELECT r.* FROM remote_sites r JOIN customers c USING(schoolCode) WHERE c.enabled=1 AND r.keyHash=?',hash(secret))
      ensure(auth,'无效的运维身份',401)
      ensure(exact(d,['schoolCode','sequence','observedAt','health','allowUpgrade',...(d?.result!==undefined?['result']:[])])&&
        validId(d.sequence)&&time(d.observedAt)&&Math.abs(Date.parse(now)-Date.parse(d.observedAt))<=120000&&
        checkedHealth(d.health)&&typeof d.allowUpgrade==='boolean','请核对时钟或心跳字段')
      const s=d.schoolCode
      ensure(auth.schoolCode===s,'学校不匹配',403)
      ensure(d.sequence>auth.sequence,'心跳已过期',409)
      run('UPDATE remote_sites SET sequence=?,lastSeen=?,health=?,allowUpgrade=? WHERE schoolCode=?',
        d.sequence,now,JSON.stringify(d.health),+d.allowUpgrade,s)
      if(!auth.lastSeen)audit(s,now,'首次心跳','学校已接入')
      mark(s,'offline',false,now)
      for(const kind of components){
        const code=d.health[kind]
        if(code!=='unknown')mark(s,kind,code!=='ok',now)
      }
      if(d.health.diskFreePercent!==null)mark(s,'disk',d.health.diskFreePercent<15,now)
      const ack=d.result===undefined?'none':receive(s,d.result,now)
      const job=d.result===undefined&&d.allowUpgrade?offer(s,now):null
      return {ok:true,ack,job}
    })
  }
  function who(ref,s){
    const me=directory.identify(ref)
    ensure(['ops','support'].includes(me.role)&&typeof s==='string'&&canSee(me,s),'无权查看该校运维',403)
    ensure(one('SELECT 1 FROM customers WHERE schoolCode=?',s),'未找到该校',404)
    return me
  }
  function manage(me,d,now){
    const {schoolCode:s,action:a,note,id}=d,ops=me.role==='ops'
    const r=site(s)
    const byId=()=>ensure(validId(id),'编号无效')
    const online=r?.keyHash&&r.lastSeen&&at(r.lastSeen)>now
    if(['issue','rotate','disable'].includes(a)){
      ensure(ops,'仅商务运营可以管理接入凭据',403)
      ensure((r?.version??0)===d.version&&(a==='issue'?!r?.keyHash:!!r?.keyHash),'凭据已变更，请刷新',409)
      if(a==='disable'){disable(s,now);return {}}
      ensure(!one("SELECT 1 FROM remote_jobs WHERE schoolCode=? AND state='running'",s),'升级中请待执行结束后轮换，紧急情况请停用',409)
      revoke('schoolCode=?',[s],now)
      const secret='sk_ops_'+randomBytes(32).toString('base64url')
      run(`INSERT INTO remote_sites (schoolCode,version,keyHash,keyHint,since) VALUES(?,?,?,?,?)
        ON CONFLICT(schoolCode) DO UPDATE SET version=excluded.version,keyHash=excluded.keyHash,
        keyHint=excluded.keyHint,since=excluded.since,sequence=0,lastSeen='',allowUpgrade=0,health=''`,
        s,d.version+1,hash(secret),secret.slice(0,13)+'…'+secret.slice(-4),now)
      return {secret}
    }
    if(['ticket','ack','resolve'].includes(a)){
      byId()
      const row=one('SELECT * FROM remote_alerts WHERE schoolCode=? AND id=?',s,id)
      ensure(row,'未找到告警',404)
      if(a==='ticket'){
        if(row.ticket)return {id:row.ticket}
        const ticket=service(me.role,'ticket',{schoolCode:s,title:names[row.kind]+' · 告警 #'+id,owner:d.owner,priority:'high',note},now).id
        run("UPDATE remote_alerts SET ticket=?,state=CASE WHEN state='open' THEN 'ack' ELSE state END,owner=?,note=?,updatedAt=? WHERE id=?",
          ticket,me.name,note,now,id)
        return {id:ticket}
      }
      if(a==='resolve')ensure(ops&&row.kind==='upgrade'&&row.state!=='resolved','仅运营可核销已排查的升级告警',403)
      else ensure(row.state==='open','告警状态已更新',409)
      run('UPDATE remote_alerts SET state=?,owner=?,note=?,updatedAt=? WHERE id=?',a==='ack'?'ack':'resolved',me.name,note,now,id)
      return {id}
    }
    if(a==='request'){
      ensure(!ops,'仅限实名售后人员申请',403)
      ensure(r?.keyHash&&validId(d.ticket)&&ticketOpen(s,d.ticket),'请先接入学校并选择未结工单',409)
      ensure(['inspect','upgrade'].includes(d.scope)&&[15,30,60,120].includes(d.minutes),'请选择操作范围和授权时长')
      ensure(!one("SELECT 1 FROM remote_grants WHERE schoolCode=? AND requestedBy=? AND scope=? AND state IN ('pending','active')",
        s,me.username,d.scope),'已有同类申请或有效授权',409)
      const enrolled=account(s)
      if(enrolled)ensure(enrolled.keyHash&&one("SELECT 1 FROM service_cases WHERE schoolCode=? AND id=? AND state IN ('open','working')",s,d.ticket),
        '请确认自助服务已启用，并选择待处理的校方工单',409)
      const target=enrolled&&d.scope==='upgrade'?dispatch(s,d.dispatchId,now):null
      if(enrolled&&d.scope==='upgrade')ensure(target,'请指定本校有效的升级交付单',409)
      const g=run(`INSERT INTO remote_grants(schoolCode,ticket,scope,minutes,requestedBy,requester,userVersion,reason,createdAt,expiresAt)
        VALUES(?,?,?,?,?,?,?,?,?,?)`,s,d.ticket,d.scope,d.minutes,me.username,me.name,me.version,note,now,iso(Date.parse(now)+86400000))
      if(enrolled)run('INSERT INTO service_consents(grantId,dispatchId,release,sequence,mode) VALUES(?,?,?,?,?)',
        g.lastInsertRowid,target?.id??'',target?.target.release??'',target?.target.sequence??0,target?.mode??'')
      return {id:g.lastInsertRowid}
    }
    if(['approve','deny','revoke'].includes(a)){
      byId()
      const g=grant(id)
      ensure(g?.schoolCode===s,'没有该申请',404)
      if(a==='revoke'){
        ensure(ops||g.requestedBy===me.username,'不能撤销其他人授权',403)
        ensure(['pending','active'].includes(g.state),'授权已结束',409)
        endGrant(g,'revoked',now,note)
      }else{
        ensure(ops&&me.username!==g.requestedBy,'须由独立的商务运营复核',403)
        ensure(g.state==='pending'&&ticketOpen(s,g.ticket)&&r?.keyHash,'申请或工单已过期',409)
        const c=consent(id)
        if(a==='approve'&&account(s))ensure(c?.state==='approved'&&c.endsAt>now,'请等待学校同意有效维护窗口',409)
        const ends=a==='approve'?(c?.endsAt||iso(Date.parse(now)+g.minutes*60000)):now
        run(`UPDATE remote_grants SET state=?,approvedBy=?,approver=?,approverVersion=?,note=?,expiresAt=? WHERE id=?`,
          a==='approve'?'active':'denied',me.username,me.name,me.version,note,ends,id)
        if(a==='approve')ensure(current(grant(id),now,true),'申请人岗位或权限已更改',409)
      }
      return {id}
    }
    if(a==='cancel'){
      ensure(typeof id==='string','请指定任务')
      const j=one('SELECT * FROM remote_jobs WHERE schoolCode=? AND id=?',s,id)
      ensure(j&&['queued','offered'].includes(j.state),'任务已执行或已取消',409)
      ensure(ops||grant(j.grantId).requestedBy===me.username,'无权取消该任务',403)
      endGrant(grant(j.grantId),'revoked',now,note)
      return {id}
    }
    ensure(a==='queue'&&!ops&&validId(d.grantId)&&typeof d.dispatchId==='string','仅限获批的实名售后人员',403)
    const g=grant(d.grantId)
    ensure(g?.schoolCode===s&&g.scope==='upgrade'&&g.requestedBy===me.username&&current(g,now),'请重新核对本人升级授权',403)
    ensure(online&&r.allowUpgrade,'该校离线或尚未允许本地升级',409)
    if(account(s))ensure(consent(g.id)?.dispatchId===d.dispatchId,'只能派发学校确认过的版本',409)
    const target=dispatch(s,d.dispatchId,now)
    ensure(target,'请选择本校当月已核验的待升级交付单',409)
    ensure(!one("SELECT 1 FROM remote_jobs WHERE schoolCode=? AND state IN ('queued','offered','running')",s)&&
      !one("SELECT 1 FROM remote_jobs WHERE grantId=? OR (dispatchId=? AND state IN ('success','rolled_back','manual'))",g.id,d.dispatchId),
      '已有在途任务、已使用授权或已办理的交付单',409)
    ensure(!one("SELECT 1 FROM remote_alerts WHERE schoolCode=? AND kind='upgrade' AND state<>'resolved'",s),
      '请运营先核查并核销上次升级异常',409)
    const jobId=randomUUID()
    run(`INSERT INTO remote_jobs(id,schoolCode,grantId,ticket,dispatchId,mode,target,operator,createdAt,updatedAt,expiresAt)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,jobId,s,g.id,g.ticket,target.id,target.mode,JSON.stringify(target.target),me.name,now,now,g.expiresAt)
    return {id:jobId}
  }
  function action(ref,d){
    return transaction(()=>{
      const now=clock().toISOString()
      const {schoolCode:s,action:a,note}=d??{}
      const me=who(ref,s)
      ensure(typeof a==='string'&&Object.hasOwn(labels,a)&&exact(d,['schoolCode','action','note',...(idFields[a]||['id']),
        ...(a==='request'&&d.scope==='upgrade'&&account(s)?['dispatchId']:[])]),
        '请检查操作和允许字段')
      ensure(typeof note==='string'&&note.trim()&&note.length<=240&&!/\p{C}/u.test(note)&&!containsServiceSecret(note),'请填写不含密钥的办理依据，最多 240 字')
      ensure(one('SELECT enabled FROM customers WHERE schoolCode=?',s).enabled||['disable','revoke','cancel','resolve','ack'].includes(a),'学校已停用',409)
      sweepInside(now)
      const result=manage(me,d,now)
      const details=[result.id,d.ticket,d.scope,d.minutes,d.grantId,d.dispatchId,a==='ticket'?d.id:'',note].filter(Boolean).join(' · ')
      audit(s,now,labels[a],details,me.name+' ('+me.username+')')
      record(me,'remote',s,labels[a]+' · '+details,now)
      return {ok:true,...result}
    })
  }
  function report(ref,s){
    return transaction(()=>{
      const list=s==null||s===''
      const now=clock().toISOString(),me=list?directory.identify(ref):who(ref,s)
      ensure(['ops','support'].includes(me.role),'无权查看运维列表',403)
      sweepInside(now)
      const fleet=remoteFleet(db,me,now)
      if(list)return {fleet,now,schoolCode:''}
      const r=site(s),summary=fleet.find(x=>x.schoolCode===s)
      const grants=all(`SELECT id,ticket,scope,minutes,requestedBy,requester,approver,state,reason,note,createdAt,expiresAt
        FROM remote_grants WHERE schoolCode=? ORDER BY state IN ('pending','active') DESC,id DESC LIMIT 100`,s)
      const enrollment=account(s)
      for(const g of grants)g.consent=consentView(consent(g.id),g)
      const permission=grants.find(g=>g.requestedBy===me.username&&g.state==='active'&&current(grant(g.id),now))
      const show=!!r?.keyHash&&(me.role==='ops'||permission)
      if(show&&r.health){
        const actor=me.name+' ('+me.username+')'
        const detail=me.role==='support'?'授权 #'+permission.id+' · 工单 #'+permission.ticket:'运营查看学校健康详情'
        if(!one("SELECT 1 FROM remote_audit WHERE schoolCode=? AND actor=? AND action='读取健康详情' AND detail=? AND createdAt>?",
          s,actor,detail,iso(Date.parse(now)-1200000)))
          audit(s,now,'读取健康详情',detail,actor)
      }
      return {schoolCode:s,serviceEnrolled:!!enrollment,serviceActive:!!enrollment?.keyHash,version:r?.version??0,
        keyActive:!!r?.keyHash,keyHint:me.role==='ops'?(r?.keyHint??''):'',lastSeen:summary.lastSeen,
        allowUpgrade:!!r?.allowUpgrade&&!!r.keyHash,status:summary.status,health:show&&r?.health?JSON.parse(r.health):null,
        fleet,now,grants,alerts:all(`SELECT id,kind,state,openedAt,updatedAt,owner,note,coalesce(ticket,0) ticket FROM remote_alerts
          WHERE schoolCode=? ORDER BY state='resolved',id DESC LIMIT 100`,s),
        jobs:all(`SELECT id,grantId,ticket,dispatchId,mode,target,state,code,operator,createdAt,updatedAt,expiresAt FROM remote_jobs
          WHERE schoolCode=? ORDER BY rowid DESC LIMIT 100`,s).map(j=>({...j,target:JSON.parse(j.target)})),
        audit:all('SELECT id,actor,action,detail,createdAt FROM remote_audit WHERE schoolCode=? ORDER BY id DESC LIMIT 200',s)}
    })
  }
  return {action,report,sync,sweep,sweepInside,endGrant,revokeSchool:(s,now)=>revoke('schoolCode=?',[s],now),revokePerson,closeTicket,checkDispatch,disable,reset}
}
