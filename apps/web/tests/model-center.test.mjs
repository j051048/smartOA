import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accuracy, asCents, budgetState, configuration, initialDraft, money, pointDetail, sceneConfiguration, yuan } from '../src/model-center.ts'
import { appGroups } from '../src/desk-apps.ts'
import { permissions } from '../src/office.ts'

const config = {
  version: 2, enabled: true, month: '2026-12', monthlyCents: 200, spent: '1.8', reserved: '0.19999999',
  slots: [{ code:'default', host:'school.invalid', configured:true, models:['m1','m2'] },
    { code:'a', host:'', configured:false, models:[] }],
  providers: [{ slot:'default', name:'校内', model:'m1', inputPrice:29, outputPrice:230, enabled:true }],
  routes: ['guide','contract','voucher','supplement'].map(scene=>({ scene, slot:'default', enabled:true, permitted:scene!=='contract' })),
  history: [],
}
test('仅超级管理员拥有入口权限，目录可通过费用或反馈检索模型页',()=>{
  assert.ok(permissions({roles:['super_admin']}).root)
  for(const roles of [['teacher'],['finance'],['administrator'],['teacher','super_admin']])
    assert.ok(!permissions({roles}).root)
  for(const query of ['费用预算','准确率','日志']){
    const entries = [{ key:'models', label:'AI 模型管理', group:'组织管理' }]
    assert.deepEqual(appGroups(entries,query)[0].entries,entries)
    assert.deepEqual(appGroups([],query),[])
  }
})
test('统一服务只提交场景开关，未授权场景不能开启，配置缺失时仍可停用',()=>{
  const school={...config,companyManaged:true}
  const draft=initialDraft(school)
  assert.throws(()=>sceneConfiguration(school,draft,'更新'))
  draft.routes[1].enabled=false
  draft.routes[2].slot='a'
  draft.providers[0].name='随意修改'
  assert.deepEqual(sceneConfiguration(school,draft,' 调整 '),{version:2,reason:'调整',
    routes:school.routes.map(({scene,permitted})=>({scene,enabled:permitted}))})
  const offline={...school,slots:[]}
  assert.throws(()=>sceneConfiguration(offline,draft,'调整'))
  for(const r of draft.routes)r.enabled=false
  assert.ok(sceneConfiguration(offline,draft,'停用').routes.every(r=>!r.enabled))
  assert.throws(()=>sceneConfiguration(offline,draft,'   '))
})
test('元与分换算保留两位小数，拒绝非法、超精度和超限输入',()=>{
  for(const cents of [0,1,29,101,99999999,100000000]) assert.equal(asCents(yuan(cents)),cents)
  for(const invalid of ['','-1','1e3','0.009','NaN','1000000.01','1,000','0x11'])assert.equal(asCents(invalid),null)
  assert.equal(money('1000000.00000001'),'¥1,000,000.00000001')
  assert.equal(money('0.20000000'),'¥0.20')
})
test('当月预算区分不限额、零额度与触顶，预留和已用按亿分之一元累加',()=>{
  assert.equal(budgetState(config).stopped,false)
  assert.equal(budgetState({...config,reserved:'0.2'}).stopped,true)
  assert.equal(budgetState({...config,monthlyCents:0,spent:'0',reserved:'0'}).stopped,true)
  assert.equal(budgetState({...config,monthlyCents:null}).stopped,false)
})
test('反馈分母仅含已评价结果，无评价不会显示 0%',()=>{
  assert.equal(accuracy({accurate:0,rated:0,eligible:40}),'—')
  assert.equal(accuracy({accurate:0,rated:1}),'0.0%')
  assert.equal(accuracy({accurate:2,rated:3,eligible:17}),'66.7%')
})
test('统一网关按请求号显示学校积分，隐藏的供应商费用、旧版空数据和重试行不作为免费依据',()=>{
  const row={id:6,requestId:'5',cost:'0',points:{month:'2027-01',version:1,state:'success',inputPrice:3,outputPrice:10,
    held:'0.054272',settled:'0.002247',released:'0.052025',reserved:'0'}}
  const result=pointDetail(row)
  assert.equal(result.title,'已扣 0.002247')
  assert.match(result.detail,/2027-01 · V1.*输入 3、输出 10 积分.*初始预留 0.054272.*释放 0.052025.*仍预留 0/)
  assert.equal(pointDetail({...row,points:null}).title,'按请求号查账单')
  assert.equal(pointDetail({...row,requestId:null}).title,'不适用')
  assert.equal(pointDetail({...row,points:{...row.points,state:'released'}}).title,'已全额释放')
  assert.equal(pointDetail({...row,points:{...row.points,state:'running',reserved:'0.054272'}}).title,'预留中 0.054272')
})
test('发布仅投影可修改字段，部署许可、主机和凭证不进入请求',()=>{
  const draft=initialDraft(config)
  draft.providers[0].apiKey='not-a-secret'
  draft.providers[0].host='fake.invalid'
  draft.routes[0].permitted=true
  draft.limited=false
  const body=configuration(config,draft,'  校内限额调整 ')
  assert.deepEqual(body,{version:2,monthlyCents:null,providers:config.providers,
    routes:config.routes.map(({scene,slot,enabled})=>({scene,slot,enabled})),reason:'校内限额调整'})
  draft.limited=true
  draft.budget='0'
  assert.equal(configuration(config,draft,'暂停').monthlyCents,0)
})
test('拒绝未授权模型、未配置连接、缺失路由、重复供应商和无理由发布',()=>{
  for(const change of [
    d=>{ d.providers[0].model='unlisted' }, d=>{ d.providers[0].slot='a' }, d=>{ d.routes.pop() },
    d=>{ d.providers.push(d.providers[0]) }, d=>{ d.routes[0].slot='b' }, d=>{ d.providers=[] },
    d=>{ d.budget='0.001' }, d=>{ d.providers[0].inputPrice='-1' },
  ]){
    const draft=initialDraft(config)
    change(draft)
    assert.throws(()=>configuration(config,draft,'测试'))
  }
  assert.throws(()=>configuration(config,initialDraft(config),'   '))
})
test('已停配的旧连接可保留原模型或停用，不可更换为任意模型',()=>{
  const previous={...config,slots:[{code:'default',configured:false,models:[]}]}
  const draft=initialDraft(previous)
  draft.providers[0].enabled=false
  assert.equal(configuration(previous,draft,'停用').providers[0].enabled,false)
  draft.providers[0].model='m2'
  assert.throws(()=>configuration(previous,draft,'更换'))
})
