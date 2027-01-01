import {strict as assert} from 'node:assert'
import test from 'node:test'
import {changeIssue,csvFor,makeRunInput,quotaChoices,rangeIssue} from '../src/agents.ts'
import {appGroups,shortcutsFor} from '../src/desk-apps.ts'

test('教师首页精简，全部应用保留智能体与校园食安，权限目录保留扫描入口，维修账号不能从常用服务进入',()=>{
  const apps=['claim','scan','leaves','repairs','venues','announcements','meetings','agents','food','drafts'].map(key=>({key,label:key,group:'日常办公'}))
  const entries=role=>shortcutsFor({roles:[role]},apps).map(a=>a.key)
  assert.deepEqual(entries('teacher'),['claim','leaves','repairs','venues','announcements','meetings','food'])
  assert.ok(entries('super_admin').includes('agents'))
  for(const role of ['vendor','repairer'])assert.ok(!entries(role).includes('agents'))
  assert.equal(appGroups(apps,'计费')[0].entries[0].key,'agents')
})

test('报账助手只送入文字与报价，扫描只送入已上传文件编号',()=>{
  const body=makeRunInput({code:'guide',price:3},'  教学耗材120元  ',10)
  assert.equal(body.text,'教学耗材120元')
  assert.equal(body.price,3)
  assert.match(body.requestId,/^[\w-]{12,64}$/)
  assert.ok(!('uploadId' in body))
  for(const value of [' ','测'.repeat(401)]) assert.throws(()=>makeRunInput({code:'guide'},value))
  for(const code of ['invoice','contract','receipt']){
    const doc=makeRunInput({code,price:1},'不应上传',8)
    assert.equal(doc.uploadId,8)
    assert.ok(!('text' in doc))
    for(const id of [-1,0,1.5,NaN]) assert.throws(()=>makeRunInput({code},'',id))
  }
})

test('月额度与补发、单价的整数边界和变更理由',()=>{
  const field=(action,points,reason='校内试点')=>changeIssue({action,points,reason})
  assert.equal(field('default',0),'')
  assert.equal(field('bonus',1_000_000),'')
  for(const amount of [0,0.9,-1,1_000_001,NaN])assert.ok(field('bonus',amount))
  assert.ok(field('price',10001))
  assert.equal(field('price',10000),'')
  assert.ok(field('bonus',10,'  '))
  assert.ok(field('quota',10))
  assert.equal(changeIssue({action:'remove',scope:'user',key:'1',reason:'还原'}),'')
})

test('同部门和相同岗位合并，重名教职工按账号选人',()=>{
  const data={people:[{id:1,name:'林',username:'a',unit:'教务',unitId:10,roles:['teacher']},
    {id:2,name:'林',username:'b',unit:'教务',unitId:10,roles:['teacher','finance']}]}
  assert.deepEqual(quotaChoices(data,'unit'),[{key:'10',label:'教务'}])
  assert.equal(quotaChoices(data,'role').length,2)
  assert.notEqual(...quotaChoices(data,'user').map(row=>row.label))
})

test('统计范围校验含首尾 366 天',()=>{
  const valid=(a,b)=>rangeIssue(a,b,'2025-01-10')
  assert.equal(valid('2024-01-01','2024-12-31'),'')
  for(const [a,b] of [['2024-01-01','2025-01-01'],['2024-01-02','2024-01-01'],['2024-02-30','2024-03-01']])
    assert.ok(valid(a,b))
})

test('导出范围使用服务端扣减和退还口径并转义分组内的逗号、引号和公式内容',()=>{
  const csv=csvFor('user',[{label:' =A1,"教师"',key:'2',calls:7,success:4,running:1,charged:12,refunded:3,net:9}])
  assert.ok(csv.startsWith('\ufeff教师'))
  assert.ok(csv.endsWith('"\' =A1,""教师""","2",7,4,1,12,3,9'))
})
