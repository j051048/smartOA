import {isDeepStrictEqual} from 'node:util'
import {ledgerAction} from './company-ledger.mjs'
import {canSee} from './company-staff.mjs'
import {containsServiceSecret} from './company-service.mjs'

export function initReviews(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS signing_reviews(
      id INTEGER PRIMARY KEY,schoolCode TEXT NOT NULL REFERENCES customers,
      kind TEXT NOT NULL,month TEXT NOT NULL,orderNo TEXT NOT NULL,
      username TEXT NOT NULL REFERENCES employees, applicant TEXT NOT NULL, createdAt TEXT NOT NULL,
      snapshot TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','expired')),
      reviewerId TEXT NOT NULL DEFAULT '',reviewer TEXT NOT NULL DEFAULT '',note TEXT NOT NULL DEFAULT '',
      reviewedAt TEXT NOT NULL DEFAULT '',serial TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS pending_license ON signing_reviews(schoolCode,kind,month,orderNo)
      WHERE state='pending';
    CREATE TRIGGER IF NOT EXISTS immutable_decision BEFORE UPDATE ON signing_reviews WHEN OLD.state<>'pending'
      BEGIN SELECT RAISE(ABORT,'immutable decision'); END;
    CREATE TRIGGER IF NOT EXISTS keep_decision BEFORE DELETE ON signing_reviews
      BEGIN SELECT RAISE(ABORT,'immutable decision'); END;
  `)
}
function visible(row,month){
  const {snapshot,...rest}=row
  const g=JSON.parse(snapshot)
  return {...g,...rest,state:row.state==='pending'&&row.month<month?'expired':row.state}
}
export function reviewRows(db,month,allowed){
  return db.prepare("SELECT * FROM signing_reviews ORDER BY state='pending' DESC,id DESC").all()
    .filter(row=>allowed(row.schoolCode)).map(r=>visible(r,month))
}
export function cancelRequests(db,field,value,now){
  const column=field==='schoolCode'?'schoolCode':'username'
  db.prepare(`UPDATE signing_reviews SET state='expired',reviewedAt=?,note='学校或经办人员权限发生变化，请重新申请'
    WHERE state='pending' AND ${column}=?`).run(now,value)
}
export function signing(ctx,me,action,data,directory){
  const {db,ensure,month,now}=ctx
  const school=data.schoolCode
  const fetch=id=>db.prepare('SELECT * FROM signing_reviews WHERE schoolCode=? AND id=?').get(school,id)
  function differentCashier(orderNo,name){
    const payer=db.prepare('SELECT username FROM payment_actors WHERE orderNo=?').get(orderNo)
    ensure(payer&&payer.username!==name,'核收人不得经办或复核同一笔充值，请核对收款记录',403)
  }
  if(action!=='review'){
    const grant=ledgerAction({...ctx,preview:true},action,data)
    if(action==='credit')differentCashier(grant.orderNo,me.username)
    const old=db.prepare(`SELECT * FROM signing_reviews WHERE schoolCode=? AND month=? AND kind=?
      AND orderNo=? AND state='pending'`).get(school,grant.month,action,grant.orderNo)
    if(old){
      ensure(old.username===me.username&&isDeepStrictEqual(grant,JSON.parse(old.snapshot)),'此授权已有待复核申请',409)
      return visible(old,month)
    }
    const id=db.prepare(`INSERT INTO signing_reviews(schoolCode,kind,month,orderNo,username,applicant,createdAt,snapshot,state)
      VALUES(?,?,?,?,?,?,?,?,'pending')`).run(school,action,grant.month,grant.orderNo,me.username,me.name,now,JSON.stringify(grant)).lastInsertRowid
    return visible(fetch(id),month)
  }
  const {decision,id,note}=data
  ensure(Number.isSafeInteger(id)&&['approve','reject'].includes(decision)&&typeof note==='string'&&
    note.trim()&&note.length<=200&&!containsServiceSecret(note),'请核对申请编号并填写 1 至 200 字复核意见，请勿填写密钥')
  const row=fetch(id)
  ensure(row,'未找到该学校的申请',404)
  const state=decision==='approve'?'approved':'rejected'
  ensure(row.username!==me.username,'不能复核本人申请',403)
  if(row.state!=='pending'){
    ensure(row.state===state&&row.note===note.trim()&&row.reviewerId===me.username,'申请已经办理或失效，请刷新列表',409)
    return visible(row,month)
  }
  ensure(row.month>=month,'申请账期已结束',409)
  let serial=''
  if(decision==='approve'){
    const applicant=directory.identify(row.username)
    ensure(applicant.role==='ops'&&canSee(applicant,school),'原经办人权限发生变化，请重新申请',409)
    if(row.kind==='credit')differentCashier(row.orderNo,me.username)
    const fields={schoolCode:school,month:row.month,...(row.kind==='credit'?{orderNo:row.orderNo}:{})}
    const preview=ledgerAction({...ctx,actor:'ops',preview:true},row.kind,fields)
    ensure(isDeepStrictEqual(preview,JSON.parse(row.snapshot)),'申请内容已变更，请驳回后重新提交',409)
    serial=ledgerAction({...ctx,actor:'ops'},row.kind,fields).serial
  }
  const result=db.prepare(`UPDATE signing_reviews SET state=?,reviewerId=?,reviewer=?,note=?,reviewedAt=?,serial=?
    WHERE schoolCode=? AND id=? AND state='pending'`).run(state,me.username,me.name,note.trim(),now,serial,school,id)
  ensure(result.changes===1,'申请已经办理，请刷新',409)
  return visible(fetch(id),month)
}
