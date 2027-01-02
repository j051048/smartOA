// Independent model ledger. Use the same millionths of a point as school PointUsage.
// Admission follows nexus-ai-command enterprise_call_budget and API key lifecycle.
// Immutable integer tariff snapshots follow nexus-ai-kuaiji operations/pricing.
import {createHash,randomBytes} from 'node:crypto'
import {verifyLicense} from './school-license.mjs'
import {infer,validateEvidence} from './company-inference.mjs'
import {beijingMonth} from './delivery-format.mjs'

const hash=value=>createHash('sha256').update(value).digest('hex')
const integer=(value,max,min=0)=>Number.isSafeInteger(value)&&value>=min&&value<=max
const fields=(o,list)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===list.length&&list.every(k=>Object.hasOwn(o,k))
export const sceneOf=Object.freeze({CLAIM_GUIDE:'guide',INVOICE:'voucher',RECEIPT:'voucher',CONTRACT:'contract',SUPPLEMENT:'supplement'})
const validMonth=m=>typeof m==='string'&&/^20[2-9]\d-(0[1-9]|1[0-2])$/.test(m)
const validSchool=s=>typeof s==='string'&&/^[a-z][a-z0-9_]{2,31}$/.test(s)
const priceKeys=['unitPriceCents','inputCostCents','outputCostCents']
const reasonCodes=['INVALID_CONFIG','INVALID_RESPONSE','INVALID_ADVICE','TIMEOUT','THROTTLED','UNAVAILABLE']
const zero={version:0,keyHint:'',keyAt:'',route:'',enabled:0,unitPriceCents:0,inputCostCents:0,outputCostCents:0}
const canonical=value=>JSON.stringify(value,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)
  ?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)):v)
export function fixed(value,scale=6){
  const n=BigInt(value)
  if(n<0n)return '-'+fixed(-n,scale)
  const base=10n**BigInt(scale),tail=String(n%base).padStart(scale,'0').replace(/0+$/,'')
  return String(n/base)+(tail?'.'+tail:'')
}
export function initGateway(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS gateway_catalog(
      route TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,seenAt TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS gateway_accounts(
      schoolCode TEXT PRIMARY KEY REFERENCES customers,version INTEGER NOT NULL,
      keyHash TEXT UNIQUE,keyHint TEXT NOT NULL,keyAt TEXT NOT NULL,enabled INTEGER NOT NULL,
      route TEXT NOT NULL,fingerprint TEXT NOT NULL,unitPriceCents INTEGER NOT NULL,
      inputCostCents INTEGER NOT NULL,outputCostCents INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS gateway_calls(
      schoolCode TEXT NOT NULL REFERENCES gateway_accounts,month TEXT NOT NULL,requestId TEXT NOT NULL,
      serial TEXT NOT NULL REFERENCES issuer_license,scene TEXT NOT NULL,requestHash TEXT NOT NULL,
      version INTEGER NOT NULL,route TEXT NOT NULL,model TEXT NOT NULL,unitPriceCents INTEGER NOT NULL,
      inputCostCents INTEGER NOT NULL,outputCostCents INTEGER NOT NULL,
      inputPrice INTEGER NOT NULL,outputPrice INTEGER NOT NULL,hold INTEGER NOT NULL,
      createdAt TEXT NOT NULL,finishedAt TEXT NOT NULL DEFAULT '',state TEXT NOT NULL DEFAULT 'running',
      inputTokens INTEGER NOT NULL DEFAULT 0,outputTokens INTEGER NOT NULL DEFAULT 0,charged INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',answer TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(schoolCode,month,requestId),
      CHECK(state IN ('running','released','success') AND charged BETWEEN 0 AND hold),
      CHECK(state='success' OR (charged=0 AND answer=''))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS gateway_month ON gateway_calls(schoolCode,month,createdAt DESC);
    CREATE INDEX IF NOT EXISTS gateway_running ON gateway_calls(createdAt) WHERE state='running';
    CREATE TRIGGER IF NOT EXISTS gateway_final BEFORE UPDATE ON gateway_calls WHEN OLD.state<>'running'
      BEGIN SELECT RAISE(ABORT,'final gateway call'); END;
    CREATE TRIGGER IF NOT EXISTS keep_gateway_call BEFORE DELETE ON gateway_calls
      BEGIN SELECT RAISE(ABORT,'immutable gateway history'); END;
    CREATE TABLE IF NOT EXISTS gateway_checks(
      schoolCode TEXT NOT NULL,month TEXT NOT NULL,sha256 TEXT NOT NULL,differences TEXT NOT NULL,
      PRIMARY KEY(schoolCode,month), FOREIGN KEY(schoolCode,month) REFERENCES issuer_statement
    ) STRICT;
  `)
}
export function disableGateway(db,school,now){
  db.prepare("UPDATE gateway_accounts SET keyHash=NULL,enabled=0,keyAt=?,version=version+1 WHERE schoolCode=? AND (keyHash IS NOT NULL OR enabled=1)").run(now,school)
}

// Run only after the independent school ledger, signed grants and receipts have been validated.
export function reconcileGateway(db,doc,sha256,ensure){
  const {schoolCode:s,month}=doc
  const imported=db.prepare('SELECT * FROM gateway_checks WHERE schoolCode=? AND month=?').get(s,month)
  if(imported){
    ensure(imported.sha256===sha256,'原始账单摘要不一致',409)
    return JSON.parse(imported.differences)
  }
  const calls=new Map(db.prepare('SELECT requestId,state,scene,inputTokens,outputTokens,charged FROM gateway_calls WHERE schoolCode=? AND month=?')
    .all(s,month).map(r=>[r.requestId,r]))
  const issues=[]
  let count=0
  const gap=(id,reason)=>{count++;if(issues.length<50)issues.push('请求 '+id+' · '+reason)}
  for(const e of doc.events){
    if(e.source!=='model')continue
    const c=calls.get(e.id)
    if(!c){
      // Local policy, connection and admission failures can be released before reaching the gateway.
      if(e.state==='success')gap(e.id,'学校已扣费，公司无对应调用')
      continue
    }
    calls.delete(e.id)
    ensure(c.state!=='running','仍有模型请求在途，稍后再对账',409)
    if(c.state!==e.state||c.scene!==e.service)gap(e.id,'场景或结算状态不同')
    else if(c.state==='success'&&(e.inputTokens!==c.inputTokens||e.outputTokens!==c.outputTokens||
      e.settled!==fixed(c.charged)))gap(e.id,'Token 用量或实扣积分不同')
  }
  for(const c of calls.values()){
    ensure(c.state!=='running','仍有模型请求在途，稍后再对账',409)
    gap(c.requestId,'学校账单缺少公司调用')
  }
  if(count>50)issues.push('共 '+count+' 条差异，仅列前 50 条。请逐笔核对原始流水。')
  db.prepare('INSERT INTO gateway_checks VALUES(?,?,?,?)').run(s,month,sha256,JSON.stringify(issues))
  return issues
}
export const eventCost=r=>BigInt(r.inputTokens)*BigInt(r.inputCostCents)+BigInt(r.outputTokens)*BigInt(r.outputCostCents)
export const eventRevenue=r=>BigInt(r.charged)*BigInt(r.unitPriceCents)
export const money=(revenue,cost)=>({revenue:fixed(revenue,8),cost:fixed(cost,8),profit:fixed(revenue-cost,8)})
// An interrupted call is dated by the recovery sweep, not by a response from the provider.
export function elapsedMs(r){
  if(r.state==='running'||r.reason==='INTERRUPTED')return null
  const ms=Date.parse(r.finishedAt)-Date.parse(r.createdAt)
  return Number.isSafeInteger(ms)&&ms>=0?ms:null
}
export const failureCode=reason=>reasonCodes.includes(reason)||reason==='INTERRUPTED'?reason:'UNAVAILABLE'
function rowView(r){
  const {requestId,scene,route,model,state,reason,inputTokens,outputTokens,cacheHitTokens,cacheMissTokens,createdAt,
    version,unitPriceCents,inputPrice,outputPrice,inputCostCents,outputCostCents}=r
  return {requestId,scene,route,model,state,reason,inputTokens,outputTokens,cacheHitTokens,cacheMissTokens,createdAt,
    version,unitPriceCents,inputPrice,outputPrice,inputCostCents,outputCostCents,
    elapsedMs:elapsedMs(r),hold:fixed(r.hold),settled:fixed(r.charged),
    released:fixed(state==='running'?0:r.hold-r.charged),...money(eventRevenue(r),eventCost(r))}
}

export function createGateway({db,publicKey,ensure,transaction,clock=()=>new Date(),gateway={}}){
  // Either the company console or the independent listener can start first on a v7 ledger.
  // Nullable columns preserve existing settlements and older writers. Never infer a historical cache split.
  transaction(()=>{
    const columns=new Set(db.prepare('PRAGMA table_info(gateway_calls)').all().map(r=>r.name))
    for(const name of ['cacheHitTokens','cacheMissTokens'])
      if(!columns.has(name))db.exec('ALTER TABLE gateway_calls ADD COLUMN '+name+' INTEGER')
  })
  const {routes={},infer:upstream=infer,timeoutMs=30000}=gateway
  const get=(sql,...p)=>db.prepare(sql).get(...p)
  const run=(sql,...p)=>db.prepare(sql).run(...p)
  const account=s=>get('SELECT * FROM gateway_accounts WHERE schoolCode=?',s)
  const fingerprint=r=>hash(JSON.stringify([r.baseUrl,r.model]))
  const stamp=ms=>new Date(ms).toISOString()
  const liveRoutes=now=>db.prepare('SELECT route,fingerprint FROM gateway_catalog WHERE seenAt>=? ORDER BY route').all(stamp(now-95000))
  function heartbeat(){
    const now=clock().toISOString()
    transaction(()=>{
      db.exec('DELETE FROM gateway_catalog')
      for(const [route,r] of Object.entries(routes))run('INSERT INTO gateway_catalog VALUES(?,?,?)',route,fingerprint(r),now)
    })
  }
  function expire(now){
    return run("UPDATE gateway_calls SET state='released',reason='INTERRUPTED',finishedAt=? WHERE state='running' AND createdAt<?",
      now.toISOString(),stamp(now-150000)).changes
  }
  const sweep=()=>transaction(()=>expire(clock()))
  function manage(d,now){
    const {action,version,schoolCode:s}=d
    const config=action==='configure'
    ensure(validSchool(s)&&['configure','issue','rotate','disable'].includes(action)&&
      fields(d,['action','schoolCode','version','note',...(config?['route','enabled',...priceKeys]:[])]),'网关参数无效')
    const customer=get('SELECT enabled FROM customers WHERE schoolCode=?',s)
    ensure(customer&&(customer.enabled||action==='disable'),'请先确认学校启用状态',409)
    const v=account(s)??{...zero,keyHash:null,fingerprint:''}
    ensure(v.version===version,'网关配置已更新，请刷新后重试',409)
    let secret
    if(config){
      const item=liveRoutes(now).find(r=>r.route===d.route)
      ensure((item||(!d.enabled&&d.route===v.route))&&typeof d.enabled==='boolean'&&integer(d.unitPriceCents,1000000,1)&&
        integer(d.inputCostCents,1000000000)&&integer(d.outputCostCents,1000000000),'请核对在线路由、积分折算单价和采购成本')
      Object.assign(v,{route:d.route,enabled:+d.enabled,fingerprint:item?.fingerprint??v.fingerprint})
      for(const key of priceKeys)v[key]=d[key]
    }else{
      ensure(action==='issue'?!v.keyHash:!!v.keyHash,'密钥状态已改变，请刷新后操作',409)
      v.keyAt=now.toISOString()
      if(action==='disable')v.keyHash=null
      else{
        secret='sk_oa_'+randomBytes(32).toString('base64url')
        v.keyHash=hash(secret)
        v.keyHint=secret.slice(0,12)+'…'+secret.slice(-4)
      }
    }
    run(`INSERT INTO gateway_accounts VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(schoolCode) DO UPDATE SET version=excluded.version,keyHash=excluded.keyHash,
      keyHint=excluded.keyHint,keyAt=excluded.keyAt,enabled=excluded.enabled,route=excluded.route,
      fingerprint=excluded.fingerprint,unitPriceCents=excluded.unitPriceCents,inputCostCents=excluded.inputCostCents,
      outputCostCents=excluded.outputCostCents`,s,v.version+1,v.keyHash,v.keyHint,v.keyAt,v.enabled,v.route,
      v.fingerprint,v.unitPriceCents,v.inputCostCents,v.outputCostCents)
    return secret?{ok:true,secret}:{ok:true}
  }
  function funding(s,m){
    const grants=db.prepare("SELECT serial,file FROM issuer_license WHERE schoolCode=? AND month=? ORDER BY kind DESC").all(s,m)
    let base,amount=0
    for(const row of grants){
      let g
      try{g=verifyLicense(row.file,publicKey)}catch{ensure(false,'授权原件无法核实',409)}
      ensure(g.serial===row.serial&&g.month===m&&g.schoolCode===s&&(g.kind==='plan'?!base:g.baseSerial===base?.serial),'授权记录不匹配',409)
      if(g.kind==='plan')base=g
      amount+=g.amount
    }
    return {base,quota:amount*1000000}
  }
  function report(s,m,page=1,state=''){
    ensure(validSchool(s)&&validMonth(m)&&integer(page,1000000,1),'请核对学校、月份或页码')
    ensure(['','success','released','running'].includes(state),'请选择有效的结算状态')
    ensure(get('SELECT schoolCode FROM customers WHERE schoolCode=?',s),'学校不存在',404)
    const v=account(s)??zero,{version,route,enabled,keyHint,keyAt,unitPriceCents,inputCostCents,outputCostCents}=v
    const now=clock(),catalog=liveRoutes(now),{base,quota}=funding(s,m)
    const rows=db.prepare(`SELECT requestId,scene,route,model,state,reason,inputTokens,outputTokens,cacheHitTokens,cacheMissTokens,
      createdAt,finishedAt,hold,charged,version,unitPriceCents,inputPrice,outputPrice,inputCostCents,outputCostCents
      FROM gateway_calls WHERE schoolCode=? AND month=? ORDER BY createdAt DESC,rowid DESC`)
    const events=[],size=20,start=(page-1)*size
    let revenue=0n,cost=0n,charged=0,held=0,released=0n,total=0,running=0,success=0,unpriced=0,inputTokens=0,outputTokens=0
    let matched=0
    for(const r of rows.iterate(s,m)){
      if(!state||r.state===state){
        if(matched>=start&&events.length<size)events.push(rowView(r))
        matched++
      }
      total++
      if(r.state==='running'){running++;held+=r.hold;continue}
      if(r.state==='success')success++
      else if(!r.inputTokens)unpriced++
      charged+=r.charged
      released+=BigInt(r.hold-r.charged)
      revenue+=eventRevenue(r)
      cost+=eventCost(r)
      inputTokens+=r.inputTokens
      outputTokens+=r.outputTokens
    }
    const checked=get('SELECT differences FROM gateway_checks WHERE schoolCode=? AND month=?',s,m)
    const differences=checked?JSON.parse(checked.differences):[]
    const reconciliation=checked?(differences.length?'mismatch':'matched'):m<beijingMonth(now)?'pending':'open'
    return {schoolCode:s,month:m,version,route,enabled:!!enabled,unitPriceCents,inputCostCents,outputCostCents,keyHint,keyAt,
      keyActive:!!v.keyHash,routes:catalog.map(r=>r.route),configured:catalog.some(r=>r.route===route&&r.fingerprint===v.fingerprint),
      serial:base?.serial??'',quota:fixed(quota),available:fixed(quota-held-charged),reserved:fixed(held),settled:fixed(charged),
      released:fixed(released),calls:total,success,running,failed:total-running-success,inputTokens,outputTokens,unpriced,
      ...money(revenue,cost),reconciliation,differences,events,page,size,total:matched,state}
  }
  const lookup=(s,m,id)=>get('SELECT * FROM gateway_calls WHERE schoolCode=? AND month=? AND requestId=?',s,m,id)
  function response(r){
    ensure(r.state!=='running','调用仍在处理，请用同一请求号查询',409)
    ensure(r.state==='success','调用失败，预留已释放',502)
    const {schoolCode,month,requestId,scene,serial,inputTokens,outputTokens}=r
    return {schoolCode,month,requestId,scene,serial,inputTokens,outputTokens,advice:JSON.parse(r.answer),settled:fixed(r.charged)}
  }
  function admit(secret,body){
    const at=clock()
    const v=typeof secret==='string'&&/^sk_oa_[A-Za-z0-9_-]{43}$/.test(secret)&&get(
      'SELECT a.* FROM gateway_accounts a JOIN customers c USING(schoolCode) WHERE a.keyHash=? AND c.enabled=1',hash(secret))
    ensure(v,'学校凭证不可用',401)
    ensure(fields(body,['schoolCode','month','serial','requestId','scene','evidence']),'请求格式有误')
    const {schoolCode:s,month:m,serial,requestId:id,scene}=body
    ensure(v.schoolCode===s,'学校不匹配',403)
    ensure(validMonth(m)&&typeof serial==='string'&&/^[a-zA-Z0-9_-]{3,64}$/.test(serial)&&typeof id==='string'&&/^[1-9][0-9]{0,19}$/.test(id),'请核对授权和请求号')
    let evidence
    try{evidence=validateEvidence(body.evidence)}catch{ensure(false,'证据字段无效')}
    ensure(scene===sceneOf[evidence.task],'业务场景不匹配')
    const requestHash=hash(canonical({serial,scene,evidence}))
    const old=lookup(s,m,id)
    if(old){
      ensure(old.requestHash===requestHash,'请求号对应的业务内容已变化',409)
      return {replayed:response(old)}
    }
    const config=Object.hasOwn(routes,v.route)&&routes[v.route]
    ensure(v.enabled&&config&&v.fingerprint===fingerprint(config),'学校模型路由未启用或已经更改',403)
    ensure(m===beijingMonth(at)&&!get('SELECT 1 FROM issuer_statement WHERE schoolCode=? AND month=?',s,m),'授权月份无效或已冻结',403)
    expire(at)
    const {base,quota}=funding(s,m)
    ensure(base&&base.serial===serial&&get('SELECT 1 FROM agreements WHERE schoolCode=? AND contract=? AND ? BETWEEN fromMonth AND toMonth',
      s,base.contract,m),'请核对学校合同和当月基础套餐',403)
    const hold=base.inputPrice*16384+base.outputPrice*512
    const {spent,busy}=get("SELECT coalesce(sum(CASE WHEN state='running' THEN hold ELSE charged END),0) spent,count(*) FILTER (WHERE state='running') busy FROM gateway_calls WHERE schoolCode=? AND month=?",s,m)
    ensure(spent+hold<=quota,'学校授权积分不足',403)
    ensure(busy<4&&get("SELECT count(*) n FROM gateway_calls WHERE state='running'").n<32&&
      get('SELECT count(*) n FROM gateway_calls WHERE schoolCode=? AND month=? AND createdAt>=?',s,m,stamp(at-60000)).n<60,'调用繁忙',429)
    run(`INSERT INTO gateway_calls(schoolCode,month,requestId,serial,scene,requestHash,version,route,model,
       unitPriceCents,inputCostCents,outputCostCents,inputPrice,outputPrice,hold,createdAt)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,s,m,id,serial,scene,requestHash,v.version,v.route,config.model,
      v.unitPriceCents,v.inputCostCents,v.outputCostCents,base.inputPrice,base.outputPrice,hold,at.toISOString())
    return {s,m,id,config,evidence}
  }
  async function advise(secret,body,trace){
    const ticket=transaction(()=>admit(secret,body))
    if(trace)trace.replayed=!!ticket.replayed
    if(ticket.replayed)return ticket.replayed
    const {s,m,id,config,evidence}=ticket
    let result,reason='',input=0,output=0,answer=''
    // An unusable answer may have genuine supplier costs. The customer always gets the full hold back.
    try{
      result=await upstream(config,evidence,{timeoutMs})
      if(!fields(result?.advice,Object.keys(evidence.facts))||!integer(result.inputTokens,16384,1)||!integer(result.outputTokens,512,1))
        throw Object.assign(new Error(),{code:'INVALID_RESPONSE'})
      answer=JSON.stringify(result.advice)
    }catch(e){
      reason=reasonCodes.includes(e?.code)?e.code:'UNAVAILABLE'
      result=e
    }
    if(integer(result?.inputTokens,16384,1)&&integer(result?.outputTokens,512,1)){
      input=result.inputTokens
      output=result.outputTokens
    }
    // Cache usage is supplier-side evidence only. It never alters the school's signed input tariff or replay response.
    const hit=result?.cacheHitTokens,miss=result?.cacheMissTokens
    const split=input>0&&integer(hit,input)&&integer(miss,input)&&hit+miss===input
    const final=transaction(()=>{
      run(`UPDATE gateway_calls SET state=?,finishedAt=?,reason=?,inputTokens=?,outputTokens=?,answer=?,
        cacheHitTokens=?,cacheMissTokens=?,
        charged=CASE WHEN ?='success' THEN inputPrice*?+outputPrice*? ELSE 0 END
        WHERE schoolCode=? AND month=? AND requestId=? AND state='running'`,
        reason?'released':'success',clock().toISOString(),reason,input,output,answer,split?hit:null,split?miss:null,
        reason?'released':'success',input,output,s,m,id)
      return lookup(s,m,id)
    })
    return response(final)
  }
  return {manage,report,heartbeat,sweep,advise}
}
