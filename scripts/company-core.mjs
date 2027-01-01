// Company-only registry. No school credentials, network or access to a campus database.
import {DatabaseSync} from 'node:sqlite'
import {createHash,createPublicKey} from 'node:crypto'
import {initService,createService,containsServiceSecret} from './company-service.mjs'
import {initWecom,resetWecom} from './company-wecom.mjs'
import {business} from './company-business.mjs'
import {initFactors,factors} from './company-mfa.mjs'
import {initRemote,createRemote} from './company-remote.mjs'
import {staffDirectory,canSee} from './company-staff.mjs'
import {initReports,reportView,readAlert,syncAlerts} from './company-reports.mjs'
import {initReviews,cancelRequests,reviewRows,signing} from './company-review.mjs'
import {releasePattern} from './delivery-format.mjs'
import {planGrant} from './school-license.mjs'
import {initDispatches,dispatchView,dispatchFile,handleDispatch,checkManual,cancelDispatches} from './company-dispatch.mjs'
import {initLedger,ledgerAction,ledgerView,licenseFile,statementFile} from './company-ledger.mjs'
import {createGateway,initGateway,disableGateway,reconcileGateway} from './company-gateway.mjs'

export class CompanyError extends Error {
  constructor(message,status=400){super(message);this.status=status}
}
export function ensure(valid,message,status=400){
  if(!valid)throw new CompanyError(message,status)
}
const code=/^[a-z][a-z0-9_]{2,31}$/,period=/^20[2-9]\d-(0[1-9]|1[0-2])$/
const allowed={
  ops:['school','updateSchool','contract','follow','plan','order','credit','readAlert','delivery','ticket','progress',
    'dispatch','cancelDispatch','acceptDispatch','serviceDispatch'],
  finance:['receive','statement','readAlert'],
  admin:['staff'],reviewer:['review'],
  support:['delivery','ticket','progress','acceptDispatch','serviceDispatch']
}
function text(value,max=500,required=true){
  if(!required&&value==null)return ''
  ensure(typeof value==='string' && (!required||value.trim()) && value.trim().length<=max && !containsServiceSecret(value) &&
    !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value.trim()),
    '请检查必填文字、长度和格式（最多 '+max+' 字）')
  return value.trim()
}
function positive(n,limit=1e12){return Number.isSafeInteger(n)&&n>0&&n<=limit}
function dateAt(when){
  const now=when.toISOString(),today=new Date(when.getTime()+28800000).toISOString().slice(0,10)
  return {now,today,month:today.slice(0,7)}
}
const schema=`
CREATE TABLE IF NOT EXISTS company_identity(
 id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL CHECK(version=1),issuer TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS customers(
 schoolCode TEXT PRIMARY KEY, name TEXT NOT NULL,contact TEXT NOT NULL,phone TEXT NOT NULL,
 owner TEXT NOT NULL,note TEXT NOT NULL,enabled INTEGER NOT NULL,version INTEGER NOT NULL,createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agreements(
 contract TEXT PRIMARY KEY,schoolCode TEXT NOT NULL REFERENCES customers,fromMonth TEXT NOT NULL,toMonth TEXT NOT NULL,
 amountCents INTEGER NOT NULL,rates TEXT NOT NULL,createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS customer_terms ON agreements(schoolCode,fromMonth,toMonth);
CREATE TABLE IF NOT EXISTS reminders(
 id INTEGER PRIMARY KEY,contract TEXT NOT NULL REFERENCES agreements,note TEXT NOT NULL,createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS latest_reminder ON reminders(contract,id);
CREATE TABLE IF NOT EXISTS deployments(
 id INTEGER PRIMARY KEY,schoolCode TEXT NOT NULL REFERENCES customers,action TEXT NOT NULL,
 release TEXT NOT NULL,revision TEXT NOT NULL,schema INTEGER NOT NULL,sequence INTEGER NOT NULL,
 backup TEXT NOT NULL,note TEXT NOT NULL,createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS customer_release ON deployments(schoolCode,id);
CREATE TABLE IF NOT EXISTS cases(
 id INTEGER PRIMARY KEY,schoolCode TEXT NOT NULL REFERENCES customers,title TEXT NOT NULL,
 priority TEXT NOT NULL,owner TEXT NOT NULL,note TEXT NOT NULL,createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS case_events(
 id INTEGER PRIMARY KEY,ticket INTEGER NOT NULL REFERENCES cases,role TEXT NOT NULL,
 state TEXT NOT NULL,note TEXT NOT NULL,createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS latest_progress ON case_events(ticket,id);
CREATE TABLE IF NOT EXISTS company_audit(
 id INTEGER PRIMARY KEY,role TEXT NOT NULL,action TEXT NOT NULL,schoolCode TEXT NOT NULL,
 detail TEXT NOT NULL,createdAt TEXT NOT NULL
);
`
export function createCompany({path,key,clock=()=>new Date(),gateway}){
  ensure(key?.type==='private'&&key.asymmetricKeyType==='ed25519','请配置公司的授权签名密钥')
  const publicKey=createPublicKey(key)
  const issuer=createHash('sha256').update(publicKey.export({format:'der',type:'spki'})).digest('hex')
  const db=new DatabaseSync(path)
  let directory
  const all=(sql,...values)=>db.prepare(sql).all(...values)
  const get=(sql,...values)=>db.prepare(sql).get(...values)
  const write=(sql,...values)=>db.prepare(sql).run(...values)
  function transaction(fn,mutate=true){
    db.exec(mutate?'BEGIN IMMEDIATE':'BEGIN')
    try{
      const result=fn()
      db.exec('COMMIT')
      return result
    }catch(error){
      db.exec('ROLLBACK')
      throw error
    }
  }
  try{
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;')
    transaction(()=>{
      const existing=get("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").n
      ensure(!existing||get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='company_identity'"),'不是公司运营数据库')
      db.exec(schema)
      if(!existing)write('INSERT INTO company_identity VALUES(1,1,?)',issuer)
      const identity=get('SELECT * FROM company_identity WHERE id=1')
      ensure(identity?.version===1 && identity.issuer===issuer,'公司数据库与签发密钥或版本不匹配')
      ensure([0,2,3,4,5,6,7].includes(get('PRAGMA user_version').user_version),'公司库结构版本不受支持')
      initLedger(db)
      directory=staffDirectory(db,ensure,Object.keys(allowed))
      initReports(db)
      initReviews(db)
      initDispatches(db)
      initGateway(db)
      initRemote(db)
      initService(db)
      initWecom(db)
      initFactors(db)
      db.exec('PRAGMA user_version=7')
    })
  }catch(e){db.close();throw e}

  const ai=createGateway({db,publicKey,ensure,transaction,clock,gateway})
  const remote=createRemote({db,publicKey,ensure,transaction,clock,directory,record,service})
  const care=createService({db,transaction,ensure,remote,clock,directory,record})
  const mfa=factors({db,ensure,transaction,record,directory,clock,remote,
    cancel:(user,now)=>cancelRequests(db,'username',user,now)})
  if(gateway)ai.heartbeat()
  function gatewayAction(ref,data){
    return transaction(()=>{
      const me=directory.identify(ref)
      ensure(me.role==='ops'&&typeof data?.schoolCode==='string'&&canSee(me,data.schoolCode),'无权管理该校网关',403)
      const now=clock(),note=text(data.note,240)
      ensure(!/sk_oa_|Bearer\s/i.test(note),'请勿在备注中填写密钥')
      const reply=ai.manage(data,now)
      const action=data.action
      const detail=action==='configure'?data.route+' · '+(data.enabled?'启用':'停用')+' · '+[data.unitPriceCents,data.inputCostCents,data.outputCostCents].join('/')+' · ':''
      record(me,'gateway'+action[0].toUpperCase()+action.slice(1),data.schoolCode,detail+note,now.toISOString())
      return reply
    })
  }
  function gatewayReport(ref,s,m,page=1,state=''){
    return transaction(()=>{
      const me=directory.identify(ref)
      ensure(['ops','finance'].includes(me.role)&&canSee(me,s),'无权查看该校计费',403)
      return ai.report(s,m,page,state)
    },false)
  }
  const readContract=row=>{
    const {rates,...columns}=row
    return {...columns,...JSON.parse(rates)}
  }
  function record(person,action,schoolCode,detail,now){
    const id=write('INSERT INTO company_audit(role,action,schoolCode,detail,createdAt) VALUES(?,?,?,?,?)',
      person.role,action,schoolCode,detail,now).lastInsertRowid
    write('INSERT INTO identity_audit VALUES(?,?,?)',id,person.username,person.name)
  }
  function customer(action,d,now){
    const attributes=[text(d.name,120),text(d.contact,60,false),text(d.phone,60,false),
      text(d.owner,60,false),text(d.note,500,false)]
    if(action==='school'){
      ensure(!get('SELECT 1 FROM customers WHERE schoolCode=?',d.schoolCode),'校码已登记，请核对客户档案',409)
      write('INSERT INTO customers VALUES(?,?,?,?,?,?,1,1,?)',d.schoolCode,...attributes,now)
    }else{
      ensure(positive(d.version)&&typeof d.enabled==='boolean','请核对学校状态和版本')
      const changed=write(`UPDATE customers SET name=?,contact=?,phone=?,owner=?,note=?,enabled=?,version=version+1
        WHERE schoolCode=? AND version=?`,...attributes,+d.enabled,d.schoolCode,d.version)
      ensure(changed.changes,'学校信息已变化，请刷新后重试',409)
    }
    return {schoolCode:d.schoolCode,detail:attributes[0]+(d.enabled===false?' · 已停用':'')}
  }
  function agreement(d,now){
    const {schoolCode,fromMonth,toMonth,amountCents}=d
    const contract=text(d.contract,64)
    ensure(typeof fromMonth==='string'&&period.test(fromMonth)&&typeof toMonth==='string'&&period.test(toMonth)
      &&fromMonth<=toMonth&&positive(amountCents),'请核对合同月份和金额')
    ensure(!get('SELECT 1 FROM agreements WHERE contract=?',contract),'合同编号已登记',409)
    ensure(!get('SELECT 1 FROM agreements WHERE schoolCode=? AND fromMonth<=? AND toMonth>=?',
      schoolCode,toMonth,fromMonth),'该校在指定月份已有合同，请检查续期时间',409)
    const rates={plan:text(d.plan,80),priceVersion:text(d.priceVersion,64),amount:d.amount,
      inputPrice:d.inputPrice,outputPrice:d.outputPrice,guide:d.guide,invoice:d.invoice,
      receipt:d.receipt,contractPrice:d.contractPrice}
    try{planGrant({schoolCode,month:fromMonth,contract,...rates})}
    catch{throw new CompanyError('套餐信息无效，请核对合同编号、基础积分和各项单价')}
    write('INSERT INTO agreements VALUES(?,?,?,?,?,?,?)',contract,schoolCode,fromMonth,toMonth,amountCents,JSON.stringify(rates),now)
    return {contract,detail:contract+' · '+fromMonth+' 至 '+toMonth}
  }
  function validateDelivery(d,planning=false){
    const {schoolCode,action,release,revision,schema,sequence}=d
    ensure(['install','adopt','upgrade','rollback'].includes(action)&&typeof release==='string'&&
      releasePattern.test(release)&&
      typeof revision==='string'&&/^[0-9a-f]{40}$/.test(revision)&&
      positive(schema,1000000)&&positive(sequence,Number.MAX_SAFE_INTEGER),'请检查版本、迁移号、交付序号与提交标识')
    const previous=all('SELECT * FROM deployments WHERE schoolCode=? ORDER BY id DESC LIMIT 2',schoolCode)
    const [last,prior]=previous
    const backup=text(d.backup,120,!planning&&(action==='upgrade'||action==='rollback'))
    if(action==='rollback'){
      ensure(last?.action==='upgrade'&&prior?.sequence===sequence&&schema===last.schema&&
        prior.schema===schema&&prior.revision===revision&&prior.release===release,'回退须对应上次升级前的同结构版本',409)
    }else if(action==='upgrade'){
      const highest=get('SELECT MAX(sequence) AS seq FROM deployments WHERE schoolCode=?',schoolCode).seq
      ensure(last&&sequence>highest&&schema>=last.schema,'请先登记现有版本，升级序号须递增且不可降低数据库版本',409)
    }else ensure(!last,'该校已有交付记录，请选择升级或回退',409)
    return backup
  }
  function delivery(d,now){
    const backup=validateDelivery(d)
    const {schoolCode,action,release,revision,schema,sequence}=d
    const inserted=write('INSERT INTO deployments(schoolCode,action,release,revision,schema,sequence,backup,note,createdAt) VALUES(?,?,?,?,?,?,?,?,?)',
      schoolCode,action,release,revision,schema,sequence,backup,text(d.note,500,false),now)
    return {sequence,deploymentId:inserted.lastInsertRowid,detail:action+' · '+release+' #'+sequence}
  }
  function service(role,action,d,now){
    const note=text(d.note),state=action==='ticket'?'open':d.state
    let id=d.id
    if(action==='ticket'){
      ensure(['normal','high'].includes(d.priority),'优先级无效')
      id=write('INSERT INTO cases(schoolCode,title,priority,owner,note,createdAt) VALUES(?,?,?,?,?,?)',
        d.schoolCode,text(d.title,120),d.priority,text(d.owner,60),note,now).lastInsertRowid
    }else{
      ensure(positive(id),'工单编号无效')
      const prev=get(`SELECT e.state FROM case_events e JOIN cases c ON e.ticket=c.id
        WHERE c.schoolCode=? AND e.ticket=? ORDER BY e.id DESC LIMIT 1`,d.schoolCode,id)
      ensure(prev&&(prev.state==='closed'?state==='open':['working','closed'].includes(state)),'请核对工单状态和所属学校',409)
    }
    write('INSERT INTO case_events(ticket,role,state,note,createdAt) VALUES(?,?,?,?,?)',id,role,state,note,now)
    return {id,detail:'#'+id+' · '+state}
  }

  function perform(ref,action,data){
    return transaction(()=>{
      const me=directory.identify(ref),actor=me.role
      ensure(allowed[actor].includes(action),'当前岗位不能办理此业务',403)
      ensure(data&&typeof data==='object'&&!Array.isArray(data),'请核对请求内容')
      const {now,month,today}=dateAt(clock())
      if(action==='staff'){
        ensure(data.username!==me.username,'不能通过管理员工功能调整自己',403)
        const person=directory.set(data)
        cancelRequests(db,'username',person.username,now)
        remote.revokePerson(person.username,now)
        if(!person.enabled||data.password)write('DELETE FROM employee_factors WHERE username=? AND encrypted IS NULL',person.username)
        record(me,'staff','',person.username+' · '+person.role+(person.enabled?'':' · 已停用')+(data.password?' · 设置初始密码':''),now)
        return person
      }
      const s=data.schoolCode
      ensure(typeof s==='string'&&code.test(s)&&!['office','pilot','campus_pilot'].includes(s),'请使用学校交付校码（3 至 32 位小写英文、数字、下划线，以字母开头）')
      if(action!=='school')ensure(canSee(me,s),'不在负责的学校范围内',403)
      const school=get('SELECT * FROM customers WHERE schoolCode=?',s)
      if(action!=='school')ensure(school,'未找到该校档案',404)
      if(['contract','plan','order','receive','credit','review','dispatch','acceptDispatch'].includes(action))
        ensure(school.enabled,'学校已停用，请先核对客户状态',409)
      let result
      if(['school','updateSchool'].includes(action)){
        result=customer(action,data,now)
        if(action==='school')directory.grantNew(me,s)
        if(action==='updateSchool'&&(!data.enabled||school.name!==data.name.trim())){
          cancelRequests(db,'schoolCode',s,now)
          disableGateway(db,s,now)
          care.disable(s,now)
          remote.disable(s,now)
          cancelDispatches(db,s,now)
        }
      }else if(action==='contract')result=agreement(data,now)
      else if(action==='readAlert'){
        syncAlerts(db,today,now)
        result=readAlert(db,{id:data.id,username:me.username,schools:[s],now,ensure})
      }else if(action==='follow'){
        const contract=text(data.contract,64)
        ensure(get('SELECT 1 FROM agreements WHERE contract=? AND schoolCode=?',contract,s),'未找到该校合同')
        write('INSERT INTO reminders(contract,note,createdAt) VALUES(?,?,?)',contract,text(data.note),now)
        result={contract,detail:contract}
      }else if(action==='delivery'){
        checkManual(db,ensure,s)
        result=delivery(data,now)
      }else if(['dispatch','cancelDispatch','acceptDispatch','serviceDispatch'].includes(action)){
        if(['acceptDispatch','cancelDispatch'].includes(action))remote.checkDispatch(s,data.id,action,data.receipt)
        result=handleDispatch({db,month,now,publicKey,ensure,validateDelivery,delivery,text,
          service:input=>service(actor,'ticket',input,now)},school,action,data)
      }else if(['ticket','progress'].includes(action)){
        if(action==='progress')ensure(positive(data.id)&&!get('SELECT 1 FROM service_cases WHERE schoolCode=? AND id=?',s,data.id),'校方工单须通过客户服务中心处理',409)
        result=service(actor,action,data,now)
        if(action==='progress'&&data.state==='closed')remote.closeTicket(s,data.id,now)
      }
      else{
        const selected=action==='review'&&positive(data.id)?
          get('SELECT month FROM signing_reviews WHERE schoolCode=? AND id=?',s,data.id)?.month:data.month
        ensure(typeof selected==='string'&&period.test(selected),'请核对申请与账期')
        const row=get('SELECT * FROM agreements WHERE schoolCode=? AND ? BETWEEN fromMonth AND toMonth',s,selected)
        const ctx={db,actor,month,now,key,contract:row?readContract(row):null,ensure}
        if(['review','plan','credit'].includes(action))result=signing(ctx,me,action,data,directory)
        else{
          const collecting=action==='receive'&&typeof data.orderNo==='string'
          const prior=collecting&&get('SELECT 1 FROM issuer_payment WHERE orderNo=?',data.orderNo)
          const actor=collecting&&get('SELECT 1 FROM payment_actors WHERE orderNo=?',data.orderNo)
          ctx.confirmLegacy=!!(prior&&!actor)
          result=ledgerAction(ctx,action,data)
          if(action==='statement'){
            const doc=JSON.parse(new TextDecoder().decode(data.bytes))
            reconcileGateway(db,doc,data.sha256,ensure)
          }
          if(collecting&&!actor&&result.state==='paid'){
            write('INSERT INTO payment_actors VALUES(?,?)',data.orderNo,me.username)
            if(prior)write('INSERT INTO legacy_confirmations VALUES(?,?,?)',data.orderNo,data.note.trim(),now)
          }
        }
      }
      if(['contract','school','updateSchool'].includes(action))syncAlerts(db,today,now)
      const detail=result.kind?'#'+result.id+' · '+(result.orderNo||result.contract)+' · '+result.month+' · '+result.state:
        result.detail||result.orderNo||result.serial||result.sha256||data.month
      record(me,action,s,detail,now)
      return result
    })
  }

  function view(ref){
    const {today,month}=dateAt(clock())
    if(alertDate!==today)refresh()
    return transaction(()=>{
      const me=directory.identify(ref,true),{role,username}=me
      const response={me,role,today,currentMonth:month,staff:[],schools:[],contracts:[],renewals:[],tickets:[],
        deliveries:[],audit:[],licenses:[],orders:[],statements:[],alerts:[],income:[],reviews:[],rollout:[],dispatches:[]}
      if(me.mustChange)return response
      const visible=s=>canSee(me,s)
      const scoped=rows=>rows.filter(row=>visible(row.schoolCode))
      const schools=scoped(all('SELECT * FROM customers ORDER BY rowid DESC')).map(s=>({...s,enabled:!!s.enabled}))
      response.schools=schools
      const codes=schools.map(s=>s.schoolCode)
      const business=role==='ops'||role==='finance'
      if(business||role==='admin'){
        response.audit=all(`SELECT a.*,coalesce(i.username,'') AS username,coalesce(i.name,'') AS name
          FROM company_audit a LEFT JOIN identity_audit i ON i.event=a.id
          WHERE a.schoolCode IN (SELECT value FROM json_each(?)) OR (a.schoolCode='' AND (? OR i.username=?))
          ORDER BY a.id DESC LIMIT 500`,JSON.stringify(codes),+(role==='admin'),username)
      }
      if(role==='admin')return {...response,staff:directory.all().map(e=>({...e,factor:mfa.state(e.username,clock().getTime())}))}
      if(role!=='support'){
        response.contracts=scoped(all(`SELECT a.*,r.note AS followNote,r.createdAt AS followAt
          FROM agreements a LEFT JOIN reminders r ON r.id=(SELECT max(id) FROM reminders WHERE contract=a.contract)
          ORDER BY a.rowid DESC`)).map(row=>{
            const c=readContract(row)
            const end=new Date(c.toMonth+'-01T00:00:00Z')
            end.setUTCMonth(end.getUTCMonth()+1)
            const daysLeft=(end.getTime()-Date.parse(today))/86400000-1
            return {...c,daysLeft,status:month<c.fromMonth?'upcoming':month>c.toMonth?'expired':'active'}
          })
        response.reviews=reviewRows(db,month,visible)
      }
      if(role==='reviewer')return response
      if(business){
        const report=reportView(db,{today,username,schools:codes,income:true})
        const byContract=new Map(response.contracts.map(c=>[c.contract,c]))
        Object.assign(response,report,{renewals:report.alerts.map(a=>byContract.get(a.contract))})
        for(const [name,rows] of Object.entries(ledgerView(db)))response[name]=scoped(rows)
        const checks=new Map(all('SELECT schoolCode,month,differences FROM gateway_checks')
          .map(row=>[row.schoolCode+'/'+row.month,row.differences==='[]'?'matched':'mismatch']))
        for(const row of response.statements)row.gatewayStatus=checks.get(row.schoolCode+'/'+row.month)??'legacy'
        const confirmed=new Set(all('SELECT orderNo FROM payment_actors').map(o=>o.orderNo))
        for(const order of response.orders)order.needsConfirmation=order.state==='paid'&&!confirmed.has(order.orderNo)
      }
      const histories=new Map()
      for(const event of all('SELECT * FROM case_events ORDER BY id')){
        if(!histories.has(event.ticket))histories.set(event.ticket,[])
        histories.get(event.ticket).push(event)
      }
      response.tickets=scoped(all('SELECT c.*,v.state customerState FROM cases c LEFT JOIN service_cases v ON c.id=v.id ORDER BY c.id DESC')).filter(t=>role!=='finance'||!t.customerState).map(t=>{
        const history=histories.get(t.id),last=history.at(-1)
        return {...t,customer:!!t.customerState,history,state:last.state,updatedAt:last.createdAt}
      }).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))
      response.deliveries=scoped(all('SELECT * FROM deployments ORDER BY id DESC'))
      if(role==='ops'||role==='support')Object.assign(response,dispatchView(db,response))
      return response
    },false)
  }
  function dispatch(id,ref,event='downloadDispatch'){
    return transaction(()=>{
      const me=directory.identify(ref)
      ensure(me.role==='ops','仅商务运营可以下载交付文件',403)
      const when=dateAt(clock())
      const {schoolCode,bytes}=dispatchFile({db,ensure,publicKey,...when},id,s=>canSee(me,s))
      if(event!=='downloadDispatch'){
        ensure(['requestPackage','readyPackage','startPackage','sentPackage','failedPackage','checkPackage'].includes(event),'无效的交付操作')
        ensure(JSON.parse(bytes).mode==='docker','演练单不能生成正式离线包',409)
      }
      if(event!=='checkPackage')record(me,event,schoolCode,id,when.now)
      return bytes
    })
  }
  function license(serial,ref){
    return transaction(()=>{
      const me=directory.identify(ref)
      ensure(me.role==='ops','仅运营可以下载授权',403)
      ensure(typeof serial==='string'&&/^[a-zA-Z0-9_-]{3,64}$/.test(serial),'无效的授权编号')
      const row=get('SELECT schoolCode FROM issuer_license WHERE serial=?',serial)
      ensure(row&&canSee(me,row.schoolCode),'授权不存在或无权查看',404)
      const file=licenseFile(db,serial)
      ensure(file,'授权原件校验失败',409)
      record(me,'downloadLicense',row.schoolCode,serial,dateAt(clock()).now)
      return file
    })
  }
  function statement(school,month,ref){
    return transaction(()=>{
      const me=directory.identify(ref)
      ensure(['ops','finance'].includes(me.role)&&canSee(me,school),'无权下载账单',403)
      ensure(code.test(school)&&period.test(month),'请核对学校和月份')
      const bytes=statementFile(db,school,month)
      ensure(bytes,'账单不存在或原件校验失败',404)
      record(me,'downloadStatement',school,month,dateAt(clock()).now)
      return bytes
    })
  }
  function provision(entries,reset=true,restored=false){
    return transaction(()=>{
      directory.provision(entries,reset)
      mfa.reset()
      const {now}=dateAt(clock())
      write("UPDATE signing_reviews SET state='expired',reviewedAt=?,note='员工目录重新初始化' WHERE state='pending'",now)
      remote.reset(now,restored)
      if(restored){care.reset(now);resetWecom(db,now)}
      if(restored){
        db.exec('DELETE FROM gateway_catalog')
        write('UPDATE gateway_accounts SET keyHash=NULL,enabled=0,keyAt=?,version=version+1',now)
        write("UPDATE gateway_calls SET state='released',reason='INTERRUPTED',finishedAt=? WHERE state='running'",now)
      }
      record(system,'provision','',String(entries.length),now)
    })
  }
  function login(username,password,challenge=false){
    const person=directory.login(username,password)
    record(person||system,person?(challenge?'passwordVerified':'login'):'loginFailed','',person?'':(/^[a-z][a-z0-9_.-]{2,31}$/.test(username)?username:''),dateAt(clock()).now)
    ensure(person,'登录名或密码不正确',401)
    return person
  }
  function change(ref,old,next){
    return transaction(()=>{
      const person=directory.change(directory.identify(ref,true),old,next)
      remote.revokePerson(person.username,dateAt(clock()).now)
      record(person,'password','','',dateAt(clock()).now)
      return person
    })
  }
  const system={role:'admin',name:'系统',username:''}
  let alertDate=''
  function refresh(){
    if(gateway)ai.heartbeat()
    ai.sweep()
    remote.sweep()
    const {today,now}=dateAt(clock())
    const count=transaction(()=>syncAlerts(db,today,now))
    alertDate=today
    return count
  }
  function ready(){return !!get("SELECT 1 FROM employees WHERE role='admin' AND enabled=1")}
  const logout=ref=>record(directory.identify(ref,true),'logout','','',dateAt(clock()).now)
  return {perform,view,dispatch,license,statement,login,change,logout,ready,refresh,provision,
    transient:path===':memory:',startFactors:mfa.start,issueFactor:mfa.issue,
    serviceAction:care.action,serviceReport:care.report,schoolService:care.school,
    business:(ref,month)=>business({db,ensure,clock,directory,transaction},ref,month),
    remoteAction:remote.action,remoteSync:remote.sync,remoteReport:remote.report,remoteSweep:remote.sweep,
    gatewayAction,gatewayReport,advise:ai.advise,close:()=>db.close()}
}
