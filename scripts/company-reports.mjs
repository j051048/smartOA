// Reminders stay inside the company database. All calendar days and months use Beijing time.
export function initReports(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS renewal_alert(
      id INTEGER PRIMARY KEY, contract TEXT NOT NULL REFERENCES agreements(contract),
      threshold INTEGER NOT NULL CHECK(threshold IN (30,7,1,0,-1)), createdAt TEXT NOT NULL,
      UNIQUE(contract,threshold)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS renewal_alert_read(
      alertId INTEGER NOT NULL REFERENCES renewal_alert(id), username TEXT NOT NULL,
      readAt TEXT NOT NULL, PRIMARY KEY(alertId,username)
    ) STRICT;
  `)
}

// Catch up only the current milestone. Keep earlier notices and each employee's receipts for
// history, but stop showing them after renewal, deactivation or entry into the next milestone.
const due=`
  WITH calendar AS (SELECT ? AS today),
  expiring AS (
    SELECT a.schoolCode,a.contract,a.toMonth,
      CAST(julianday(a.toMonth||'-01','+1 month','-1 day')-julianday(today) AS INTEGER) AS daysLeft
    FROM agreements a JOIN customers c USING(schoolCode) CROSS JOIN calendar
    WHERE c.enabled=1 AND NOT EXISTS (
      SELECT 1 FROM agreements n WHERE n.schoolCode=a.schoolCode AND n.fromMonth>a.toMonth
        AND n.fromMonth<=max(substr(today,1,7),strftime('%Y-%m',a.toMonth||'-01','+1 month'))
    )
  ),
  due AS (
    SELECT *, CASE WHEN daysLeft<0 THEN -1 WHEN daysLeft<=1 THEN daysLeft
      WHEN daysLeft<=7 THEN 7 ELSE 30 END AS threshold
    FROM expiring WHERE daysLeft<=30
  )`

export function syncAlerts(db,today,now){
  return db.prepare(due+`
    INSERT INTO renewal_alert(contract,threshold,createdAt)
    SELECT contract,threshold,? FROM due WHERE 1
    ON CONFLICT(contract,threshold) DO NOTHING`).run(today,now).changes
}

const stages={'-1':'已逾期',0:'今日到期',1:'明日到期',7:'7 天内到期',30:'30 天内到期'}
const visible=` FROM due d JOIN renewal_alert a USING(contract,threshold)
  WHERE d.schoolCode IN (SELECT value FROM json_each(?))`
const scope=schools=>JSON.stringify(Array.isArray(schools)?schools:[])

export function readAlert(db,{id,username,schools,now,ensure}){
  ensure(Number.isSafeInteger(id)&&id>0&&typeof username==='string'&&username.length,'提醒编号或员工信息无效')
  const today=new Date(Date.parse(now)+28800000).toISOString().slice(0,10)
  const row=db.prepare(due+' SELECT d.schoolCode,d.contract'+visible+' AND a.id=?')
    .get(today,scope(schools),id)
  ensure(row,'提醒已结束或不在当前客户范围内',404)
  db.prepare(`INSERT INTO renewal_alert_read(alertId,username,readAt) VALUES(?,?,?)
    ON CONFLICT(alertId,username) DO NOTHING`).run(id,username,now)
  return {id,schoolCode:row.schoolCode,contract:row.contract,detail:row.contract}
}

// Contract registration and actual receipts are separate flows. Pending and paid-but-unissued
// balances are current order states, grouped by the order month, never added to receipts.
const incomeSql=`
  WITH permitted AS (SELECT DISTINCT value AS schoolCode FROM json_each(?)),
  period AS (SELECT strftime('%Y-%m',?,'start of month','-11 months') AS first,substr(?,1,7) AS last),
  entries(schoolCode,month,contractCents,receivedCents,pendingCents,unissuedCents,receivedCount) AS (
    SELECT a.schoolCode,strftime('%Y-%m',a.createdAt,'+8 hours'),a.amountCents,0,0,0,0
      FROM agreements a JOIN permitted USING(schoolCode)
    UNION ALL
    SELECT o.schoolCode,strftime('%Y-%m',p.receivedAt,'+8 hours'),0,p.amountCents,0,0,1
      FROM issuer_payment p JOIN issuer_order o USING(orderNo) JOIN permitted USING(schoolCode)
    UNION ALL
    SELECT o.schoolCode,o.month,0,0,
      CASE WHEN p.orderNo IS NULL THEN o.amountCents ELSE 0 END,coalesce(p.amountCents,0),0
      FROM issuer_order o JOIN permitted USING(schoolCode)
        LEFT JOIN issuer_payment p USING(orderNo) LEFT JOIN issuer_license l USING(orderNo)
      WHERE l.orderNo IS NULL
  )
  SELECT schoolCode,month,sum(contractCents) AS contractCents,sum(receivedCents) AS receivedCents,
    sum(pendingCents) AS pendingCents,sum(unissuedCents) AS unissuedCents,sum(receivedCount) AS receivedCount
  FROM entries CROSS JOIN period WHERE month BETWEEN first AND last
  GROUP BY schoolCode,month ORDER BY month DESC,schoolCode`

export function reportView(db,{today,username,schools,income}){
  if(!Array.isArray(schools)||!schools.length||typeof username!=='string'||!username.length)
    return {alerts:[],income:[]}
  const allowed=scope(schools)
  const rows=db.prepare(due+`
    SELECT a.id,d.schoolCode,d.contract,d.toMonth,d.daysLeft,a.threshold,a.createdAt,
      EXISTS(SELECT 1 FROM renewal_alert_read r WHERE r.alertId=a.id AND r.username=?) AS seen`
    +visible+' ORDER BY seen,d.daysLeft,a.id DESC').all(today,username,allowed)
  return {
    alerts:rows.map(({threshold,seen,...row})=>({...row,stage:stages[threshold],read:!!seen})),
    income:income===true?db.prepare(incomeSql).all(allowed,today,today).map(row=>({...row})):[]
  }
}
