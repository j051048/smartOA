// Local issuer. The caller authorizes the session and wraps each action plus its audit in BEGIN IMMEDIATE.
import {createHash,createPublicKey} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {planGrant,creditGrant,issueLicense,verifyLicense} from './school-license.mjs'
import {reconcileStatement} from './statement-check.mjs'
import {containsServiceSecret} from './company-service.mjs'

const grantFields=['schoolCode','contract','plan','priceVersion','amount','inputPrice','outputPrice',
  'guide','invoice','receipt','contractPrice']
const orderFields=['schoolCode','month','serial','orderNo','amount','amountCents']
const actions={
  plan:['ops'], order:['ops','order'], credit:['ops','orderNo'],
  receive:['finance','orderNo','paymentRef','amountCents','note'],
  statement:['finance','sha256','bytes']
}
const validId=s=>typeof s==='string' && /^[A-Za-z0-9_-]{3,64}$/.test(s)
const validMonth=m=>typeof m==='string' && /^20[2-9]\d-(0[1-9]|1[0-2])$/.test(m)
const shape=(o,fields)=>o && typeof o==='object' && !Array.isArray(o) &&
  fields.length===Object.keys(o).length && fields.every(f=>Object.hasOwn(o,f))
const subset=(o,fields)=>Object.fromEntries(fields.map(k=>[k,o[k]]))
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')

export function initLedger(db){
  // Four independent facts. A payment cannot change an imported order, nor can issuing change a receipt.
  db.exec(`
    CREATE TABLE IF NOT EXISTS issuer_license(
      serial TEXT PRIMARY KEY, schoolCode TEXT NOT NULL, month TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('plan','credit')),
      orderNo TEXT UNIQUE REFERENCES issuer_payment(orderNo),
      grantJson TEXT NOT NULL, file TEXT NOT NULL, sha256 TEXT NOT NULL, createdAt TEXT NOT NULL,
      CHECK((kind='plan')=(orderNo IS NULL))
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS issuer_base ON issuer_license(schoolCode,month) WHERE kind='plan';
    CREATE INDEX IF NOT EXISTS issuer_month ON issuer_license(schoolCode,month);
    CREATE TABLE IF NOT EXISTS issuer_order(
      orderNo TEXT PRIMARY KEY, schoolCode TEXT NOT NULL, month TEXT NOT NULL,
      serial TEXT NOT NULL REFERENCES issuer_license(serial),
      amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 100000000),
      amountCents INTEGER NOT NULL CHECK(amountCents BETWEEN 1 AND 100000000),
      createdAt TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS issuer_orders ON issuer_order(schoolCode,month);
    CREATE TABLE IF NOT EXISTS issuer_payment(
      orderNo TEXT PRIMARY KEY REFERENCES issuer_order(orderNo),
      paymentRef TEXT NOT NULL UNIQUE, amountCents INTEGER NOT NULL, note TEXT NOT NULL, receivedAt TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS issuer_statement(
      schoolCode TEXT NOT NULL, month TEXT NOT NULL, sha256 TEXT NOT NULL,
      file BLOB NOT NULL CHECK(length(file) BETWEEN 1 AND 33554432),
      report TEXT NOT NULL, createdAt TEXT NOT NULL, PRIMARY KEY(schoolCode,month)
    ) STRICT;
  `)
  for(const table of ['license','order','payment','statement'])for(const action of ['UPDATE','DELETE']){
    db.exec(`CREATE TRIGGER IF NOT EXISTS issuer_${table}_no_${action} BEFORE ${action} ON issuer_${table}
      BEGIN SELECT RAISE(ABORT,'issuer ledger is append-only'); END`)
  }
}

const orders=`SELECT o.*,coalesce(p.paymentRef,'') AS paymentRef,coalesce(p.note,'') AS note,
  coalesce(p.receivedAt,'') AS receivedAt,coalesce(l.createdAt,'') AS issuedAt,
  CASE WHEN l.serial IS NOT NULL THEN 'issued' WHEN p.paymentRef IS NOT NULL THEN 'paid' ELSE 'pending' END AS state
  FROM issuer_order o LEFT JOIN issuer_payment p ON p.orderNo=o.orderNo
  LEFT JOIN issuer_license l ON l.orderNo=o.orderNo`
const orderByNo=(db,no)=>db.prepare(orders+' WHERE o.orderNo=?').get(no)
const baseByMonth=(db,school,month)=>db.prepare("SELECT * FROM issuer_license WHERE schoolCode=? AND month=? AND kind='plan'").get(school,month)
const licenseRow=row=>({...JSON.parse(row.grantJson),createdAt:row.createdAt})
const reportRow=row=>({...JSON.parse(row.report),createdAt:row.createdAt})

export function ledgerView(db){
  return {
    licenses:db.prepare('SELECT grantJson,createdAt FROM issuer_license ORDER BY rowid DESC').all().map(licenseRow),
    orders:db.prepare(orders+' ORDER BY o.rowid DESC').all(),
    statements:db.prepare('SELECT report,createdAt FROM issuer_statement ORDER BY rowid DESC').all().map(reportRow)
  }
}

export function licenseFile(db,serial){
  const row=db.prepare('SELECT file,sha256 FROM issuer_license WHERE serial=?').get(serial)
  return row && hash(row.file)===row.sha256?row.file:null
}
export function statementFile(db,schoolCode,month){
  const row=db.prepare('SELECT file,sha256 FROM issuer_statement WHERE schoolCode=? AND month=?').get(schoolCode,month)
  return row && hash(row.file)===row.sha256?Buffer.from(row.file):null
}

// Never return raw assertion failures. They can contain the rejected file and its business identifiers.
function checked(ensure,message,fn){
  try{return fn()}catch{ensure(false,message)}
}
function original(ctx,row){
  const {ensure,key}=ctx
  const g=checked(ensure,'历史授权验签失败，请核对签发密钥和原件',()=>verifyLicense(row.file,createPublicKey(key)))
  ensure(hash(row.file)===row.sha256 && g.serial===row.serial && g.schoolCode===row.schoolCode &&
    g.kind===row.kind && g.month===row.month && g.orderNo===(row.orderNo??'') &&
    isDeepStrictEqual(g,JSON.parse(row.grantJson)),'授权原件与公司登记不一致')
  return g
}
function issue(ctx,grant,old){
  const {db,key,now,ensure}=ctx
  if(ctx.preview){
    ensure(!old,'本期套餐或该订单已经签发，请下载原件',409)
    const {serial,...snapshot}=grant
    return snapshot
  }
  if(old){
    const prior=original(ctx,old)
    ensure(isDeepStrictEqual({...grant,serial:prior.serial},prior),'该校本期已有不同的授权，请检查原件')
    return licenseRow(old)
  }
  const file=checked(ensure,'授权签发失败，请核对签发配置',()=>issueLicense(grant,key))
  db.prepare(`INSERT INTO issuer_license(serial,schoolCode,month,kind,orderNo,grantJson,file,sha256,createdAt)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(grant.serial,grant.schoolCode,grant.month,grant.kind,grant.orderNo||null,
    JSON.stringify(grant),file,hash(file),now)
  return {...grant,createdAt:now}
}

function verifyMonth(ctx,{schoolCode,month,sha256,bytes}){
  const {db,month:current,key,ensure,now}=ctx
  ensure(month<current,'只对账已结束的月份')
  ensure(typeof sha256==='string' && /^[a-f0-9]{64}$/.test(sha256) && Buffer.isBuffer(bytes) &&
    bytes.length>0 && bytes.length<=33554432,'请提供独立留存的 SHA-256 摘要和不超过 32 MiB 的账单原件')
  let report
  try{report=reconcileStatement(bytes,{publicKey:createPublicKey(key),school:schoolCode,month,sha256})}
  catch(e){ensure(false,e?.constructor?.name==='Mismatch'?e.message:'无法核对账单或验签公钥')}
  ensure(report.licensed,'试算账单不能计入公司对账')
  const doc=JSON.parse(new TextDecoder().decode(bytes))
  ensure(Date.parse(doc.frozenAt)<=Date.parse(now),'冻结时间晚于当前时间，请核查时钟和原文件')
  const signed=db.prepare('SELECT serial,file,sha256,grantJson FROM issuer_license WHERE schoolCode=? AND month=?').all(schoolCode,month)
  const paid=db.prepare(`SELECT o.orderNo,o.serial,o.amount,o.amountCents,p.paymentRef,p.amountCents AS receivedCents,
      l.serial AS issuedSerial FROM issuer_order o JOIN issuer_payment p ON o.orderNo=p.orderNo
      LEFT JOIN issuer_license l ON l.orderNo=o.orderNo
      WHERE o.schoolCode=? AND o.month=?`).all(schoolCode,month)
  // Schools may import several credits in a different order. Compare the complete set of signed envelopes.
  const bySerial=new Map(signed.map(row=>[row.serial,row]))
  ensure(bySerial.size===doc.plans.length,'账单授权数量与公司签发记录不符，请核查漏导入或漏登记的授权')
  const receipts=new Map(paid.map(o=>[o.issuedSerial,o]))
  ensure(paid.length===signed.length-1 && !receipts.has(null),'有收款未完成签发，请先核清差异')
  for(const p of doc.plans){
    const row=bySerial.get(p.serial)
    const envelope=JSON.parse(p.signedFile)
    ensure(row && hash(row.file)===row.sha256 && isDeepStrictEqual(JSON.parse(row.file),envelope),
      '账单授权与公司签发原件不一致')
    // The independent statement checker already verified this envelope. Compare its signed values
    // against both the original school order and the independently recorded company payment.
    const g=JSON.parse(Buffer.from(envelope.payload,'base64url').toString('utf8'))
    ensure(isDeepStrictEqual(g,JSON.parse(row.grantJson)),'授权原件与公司登记不一致')
    if(g.kind==='credit'){
      const o=receipts.get(g.serial)
      ensure(o && o.orderNo===g.orderNo && o.serial===g.baseSerial && o.amount===g.amount &&
        o.amountCents===g.amountCents && o.receivedCents===g.amountCents && o.paymentRef===g.paymentRef,
        '追加授权与校方订单或公司实收记录不符')
    }
  }
  const old=db.prepare('SELECT sha256,report,createdAt FROM issuer_statement WHERE schoolCode=? AND month=?').get(schoolCode,month)
  if(old){
    ensure(old.sha256===sha256 && statementFile(db,schoolCode,month)?.equals(bytes),'本期对账已留档，不可覆盖不同版本')
    ensure(isDeepStrictEqual(report,JSON.parse(old.report)),'原件复算结果与历史对账报告不一致')
    return reportRow(old)
  }
  db.prepare('INSERT INTO issuer_statement(schoolCode,month,sha256,file,report,createdAt) VALUES(?,?,?,?,?,?)')
    .run(schoolCode,month,sha256,bytes,JSON.stringify(report),now)
  return {...report,createdAt:now}
}

export function ledgerAction(ctx,action,data){
  const {db,actor,month:current,now,contract,ensure}=ctx
  ensure(Object.hasOwn(actions,action) && actor===actions[action][0],'无权执行此操作')
  ensure(shape(data,['schoolCode','month',...actions[action].slice(1)]),'请求字段不完整或包含额外内容')
  const {schoolCode,month,orderNo,paymentRef,amountCents,note}=data
  ensure(typeof schoolCode==='string' && /^[A-Za-z][A-Za-z0-9_]{2,31}$/.test(schoolCode) &&
    validMonth(month) && validMonth(current),'校码或月份有误')
  if(action==='statement')return verifyMonth(ctx,data)
  ensure(contract?.schoolCode===schoolCode && month>=contract.fromMonth && month<=contract.toMonth,
    '未找到本校该月份有效合同')
  const base=baseByMonth(db,schoolCode,month)
  const terms={...subset(contract,grantFields),month}
  if(action==='plan'){
    const last=String(Number(current.slice(0,4))+1)+current.slice(4)
    ensure(month>=current && month<=last,'套餐仅可签发本月及未来十二个月')
    const grant=checked(ensure,'请核对合同中的套餐、数量和单价',()=>planGrant(terms))
    return issue(ctx,grant,base)
  }
  ensure(month===current,'充值订单、核收和追加签发仅限当月')
  ensure(base,'该校本月尚未签发基础套餐')
  const plan=original(ctx,base)
  ensure(Object.entries(terms).every(([k,v])=>plan[k]===v),'原始授权与当前合同不一致')
  if(action==='order'){
    const o=data.order
    ensure(shape(o,orderFields) && o.schoolCode===schoolCode && o.month===month && o.serial===plan.serial,
      '请导入对应学校、本月和套餐的校方审批订单')
    checked(ensure,'请核对订单号、追加积分和合同金额',()=>creditGrant(plan,o,'validation'))
    const old=orderByNo(db,o.orderNo)
    if(old){
      ensure(orderFields.every(k=>old[k]===o[k]),'该订单号已登记其他内容')
      return old
    }
    db.prepare('INSERT INTO issuer_order(schoolCode,month,serial,orderNo,amount,amountCents,createdAt) VALUES(?,?,?,?,?,?,?)')
      .run(...orderFields.map(k=>o[k]),now)
    return orderByNo(db,o.orderNo)
  }
  ensure(validId(orderNo),'请核对订单号')
  const order=orderByNo(db,orderNo)
  ensure(order && order.schoolCode===schoolCode && order.month===month && order.serial===plan.serial,'未找到对应的充值订单')
  if(action==='receive'){
    ensure(amountCents===order.amountCents,'实收金额与校方订单不符')
    ensure(validId(paymentRef),'收款流水号需为 3 至 64 位字母、数字、下划线或连字符')
    ensure(typeof note==='string' && note.trim() && [...note].length<=200 && !/\p{C}/u.test(note)&&!containsServiceSecret(note),
      '请填写 1 至 200 字的人工核收依据，请勿填写密钥')
    if(order.state!=='pending'){
      ensure(order.paymentRef===paymentRef && (order.note===note.trim()||ctx.confirmLegacy&&order.state==='paid'),
        '此订单已核收，不能覆盖原始记录')
      return order
    }
    ensure(!db.prepare('SELECT 1 FROM issuer_payment WHERE paymentRef=?').get(paymentRef),'该收款流水号已核收过其他订单')
    const total=db.prepare(`SELECT count(*) AS n,coalesce(sum(o.amount),0) AS points
      FROM issuer_order o JOIN issuer_payment USING(orderNo) WHERE o.schoolCode=? AND o.month=?`).get(schoolCode,month)
    ensure(total.n<4999 && total.points+order.amount<=1000000000,'已达当月可追加额度或月结版本数上限')
    db.prepare('INSERT INTO issuer_payment(orderNo,paymentRef,amountCents,note,receivedAt) VALUES(?,?,?,?,?)')
      .run(orderNo,paymentRef,amountCents,note.trim(),now)
    return orderByNo(db,orderNo)
  }
  ensure(order.state!=='pending','财务尚未确认收款，不能签发')
  const grant=checked(ensure,'订单与原套餐不一致',()=>creditGrant(plan,subset(order,orderFields),order.paymentRef))
  return issue(ctx,grant,db.prepare('SELECT * FROM issuer_license WHERE orderNo=?').get(orderNo))
}
