import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {initReports,syncAlerts,reportView,readAlert} from './company-reports.mjs'
import {initLedger} from './company-ledger.mjs'

function fixture(t){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA trusted_schema=OFF;
    CREATE TABLE customers(schoolCode TEXT PRIMARY KEY,enabled INTEGER NOT NULL);
    CREATE TABLE agreements(contract TEXT PRIMARY KEY,schoolCode TEXT NOT NULL REFERENCES customers,
      fromMonth TEXT NOT NULL,toMonth TEXT NOT NULL,amountCents INTEGER NOT NULL,createdAt TEXT NOT NULL);
    INSERT INTO customers VALUES ('east',1),('west',1);
  `)
  initLedger(db)
  initReports(db)
  initReports(db)
  const add=(code,no,from,to,amount=60000,created='2026-02-28T16:00:00.000Z')=>
    db.prepare('INSERT INTO agreements VALUES(?,?,?,?,?,?)').run(no,code,from,to,amount,created)
  const view=(today,schools=['east'],username='mei',income=true)=>reportView(db,{today,schools,username,income})
  const sync=today=>syncAlerts(db,today,today+'T00:00:00.000Z')
  const read=(id,now,schools=['east'],username='mei')=>readAlert(db,{id,now,schools,username,ensure:assert.ok})
  return {db,add,view,sync,read}
}

test('续费提醒按北京时间跨年分级、重跑去重和个人已读隔离，停机错过节点只补当前级',t=>{
  const {db,add,view,sync,read}=fixture(t)
  add('east','A','2026-02','2026-12')
  add('west','B','2026-02','2026-12')
  assert.equal(sync('2026-11-30'),0)
  assert.equal(sync('2026-12-01'),2)
  assert.equal(sync('2026-12-01'),0)
  assert.equal(sync('2026-12-09'),0)
  const first=view('2026-12-01').alerts[0]
  assert.deepEqual(first,{id:first.id,contract:'A',schoolCode:'east',stage:'30 天内到期',daysLeft:30,
    toMonth:'2026-12',read:false,createdAt:'2026-12-01T00:00:00.000Z'})
  const midnight='2026-11-30T16:00:00.000Z'
  assert.throws(()=>read(first.id,midnight,['west']))
  assert.throws(()=>read(first.id,midnight,[]))
  assert.throws(()=>read(first.id,'2026-11-30T15:59:59.999Z'))
  assert.equal(read(first.id,midnight).schoolCode,'east')
  read(first.id,'2026-12-01T05:00:00.000Z')
  assert.equal(view('2026-12-02').alerts[0].read,true)
  assert.equal(view('2026-12-02',['east'],'li').alerts[0].read,false)
  assert.equal(db.prepare('SELECT readAt FROM renewal_alert_read').get().readAt,midnight)
  assert.equal(sync('2026-12-24'),2)
  assert.throws(()=>read(first.id,'2026-12-23T16:00:00.000Z'))
  const week=view('2026-12-24').alerts
  assert.equal(week.length,1)
  assert.equal(week[0].stage,'7 天内到期')
  assert.equal(week[0].read,false)
  assert.equal(sync('2026-12-30'),2)
  assert.equal(view('2026-12-30').alerts[0].stage,'明日到期')
  assert.equal(sync('2026-12-31'),2)
  assert.equal(view('2026-12-31').alerts[0].stage,'今日到期')
  assert.equal(sync('2027-01-01'),2)
  assert.equal(view('2027-01-01').alerts[0].daysLeft,-1)
  assert.equal(sync('2027-02-15'),0)
  add('east','C','2027-04','2027-05')
  assert.equal(sync('2027-06-10'),1)
  assert.deepEqual(view('2027-06-10').alerts.map(a=>[a.contract,a.stage]),[['C','已逾期']])
})

test('闰月、校方停用再启用、相邻续约和跨月中断后新合同生效均正确收起历史提醒',t=>{
  const {db,add,view,sync,read}=fixture(t)
  add('east','old','2028-01','2028-02')
  add('west','west-old','2028-01','2028-02')
  assert.equal(sync('2028-02-29'),2)
  const alert=view('2028-02-29').alerts[0]
  assert.equal(alert.daysLeft,0)
  db.exec("UPDATE customers SET enabled=0 WHERE schoolCode='east'")
  assert.deepEqual(view('2028-02-29').alerts,[])
  assert.throws(()=>read(alert.id,'2028-02-29T00:00:00Z'))
  db.exec("UPDATE customers SET enabled=1 WHERE schoolCode='east'")
  assert.equal(sync('2028-02-29'),0)
  assert.equal(view('2028-02-29').alerts[0].id,alert.id)
  add('east','renewed','2028-03','2028-08')
  assert.deepEqual(view('2028-02-29').alerts,[])
  assert.throws(()=>read(alert.id,'2028-02-29T00:00:00Z'))
  add('west','return','2028-04','2028-09')
  assert.equal(sync('2028-03-01'),1)
  assert.equal(view('2028-03-01',['west']).alerts[0].stage,'已逾期')
  assert.equal(sync('2028-04-01'),0)
  assert.deepEqual(view('2028-04-01',['west']).alerts,[])
})

test('收入按可见学校和北京核收月统计分，登记金额与未收、已收待签分列，重复查询和签发不重复计收',t=>{
  const {db,add,view}=fixture(t)
  const today='2026-12-31'
  const before='2025-12-31T15:59:59.999Z',start='2025-12-31T16:00:00.000Z'
  const jan='2026-01-31T15:59:59.999Z',feb='2026-01-31T16:00:00.000Z'
  add('east','old','2025-01','2025-12',9876,before)
  add('east','live','2026-05','2026-09',60001,start)
  add('east','future','2027-01','2027-04',91000,'2026-12-31T16:00:00.000Z')
  add('west','B','2026-02','2026-12',55555,start)
  const issue=(school,serial,order=null)=>db.prepare('INSERT INTO issuer_license VALUES(?,?,?,?,?,?,?, ?,?)')
    .run(serial,school,'2026-01',order?'credit':'plan',order,'{}','{}','hash',jan)
  issue('east','L-east')
  issue('west','L-west')
  const order=(school,no,cents,paidAt)=>{
    db.prepare('INSERT INTO issuer_order VALUES(?,?,?,?,?,?,?)')
      .run(no,school,'2026-01','L-'+school,11,cents,jan)
    if(paidAt)db.prepare('INSERT INTO issuer_payment VALUES(?,?,?,?,?)').run(no,'ref-'+no,cents,'test',paidAt)
  }
  order('west','west1',9999,jan)
  order('east','unpaid',2515)
  order('east','paid1',1999,jan)
  order('east','paid2',2,jan)
  order('east','late',1234,feb)
  issue('east','one','paid1')
  const rows=[
    {schoolCode:'east',month:'2026-02',contractCents:0,receivedCents:1234,pendingCents:0,unissuedCents:0,receivedCount:1},
    {schoolCode:'east',month:'2026-01',contractCents:60001,receivedCents:2001,pendingCents:2515,unissuedCents:1236,receivedCount:2}
  ]
  assert.deepEqual(view(today).income,rows)
  assert.deepEqual(view(today,['east','east']).income,rows)
  assert.deepEqual(view(today,['west']).income.map(r=>r.receivedCents),[9999])
  assert.deepEqual(view(today,['east'],'mei',false).income,[])
  assert.deepEqual(view(today,[]),{income:[],alerts:[]})
  issue('east','two','paid2')
  issue('east','three','late')
  db.exec("UPDATE customers SET enabled=0 WHERE schoolCode='east'")
  assert.deepEqual(view(today).income,rows.map(r=>({...r,unissuedCents:0})))
})
